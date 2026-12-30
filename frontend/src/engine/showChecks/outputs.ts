/**
 * SHOW CHECK › OUTPUTS — OSC receivers, networks, ports, DMX, MIDI, TRANSPORT apps. [0.39.0] What the host says about a
 * send (oscListSenders, the Art-Net sender) decides which branch fires; its own error text is never shown.
 */
import type { ShowFix, ShowSubject } from '../showCheckStore';
import type { CheckDef, RawFinding, ShowCtx, ShowOscTarget, ShowTransportApp } from './types';
import type { TransportCmd } from '@/settings/transportPresets';
import type { NetInterface } from '../oscViewerStore';
import { inSetList, nameList, plural, routeSubject, skip, songSubject, subject } from './util';
import {
  fmtMs, heavySentence, HOST_MIN_SAMPLES, HOST_MIN_STREAMED_MS, HOST_PROBLEM_MAX, HOST_PROBLEM_P95, HOST_WARN_MAX, HOST_WARN_P95, MACHINE_FIX_GUIDE,
  outputsInUse, PAUSE_MS, PAUSE_PATTERN_MS, PAUSE_PROBLEM_COUNT, PAUSE_PROBLEM_MS, PAUSE_WARN_COUNT, PAUSE_WARN_MS, pauseCauses, pct, SLOW_WARN_SHARE,
} from './machine';
// a STANDBY holds OSC, DMX and the transport apps by design, and its LightAct files are the LIVE computer's: judged there [0.43.0]
import { backupStandsDown } from './backup';

type Tab = 'osc' | 'transport' | 'tc';

/** OPEN SETTINGS › …: the tab, and what is set there ("Wall's host and port are set"). */
function openSettings(tab: Tab, where: string, extra = ''): ShowFix {
  const name = tab === 'osc' ? 'OSC & NETWORK' : tab === 'transport' ? 'TRANSPORT' : 'TIMECODE';
  return { label: `OPEN SETTINGS › ${name}`, help: `Open Settings › ${name}, where ${where}${extra}.`, show: { settings: tab } };
}

const DETECT = ' — ⌕ DETECT NETWORKS in Settings › OSC & NETWORK lists this computer\'s adapters and their subnets';

/** the end of sys-ui-stall's and sys-ui-slow's detail: StruKture's own heavy jobs, and what to do */
const stallAdvice = (c: ShowCtx): string => `${heavySentence(c)} Close programs the show does not need, and leave big edits — a long KEYFRAMES lane, opening a project — for between songs.`;

const OPEN_MIDI: ShowFix = {
  label: 'OPEN SETTINGS › MIDI',
  help: 'Open Settings › MIDI, where the MIDI output the routes\' CCs go to is chosen from the ports this computer has.',
  show: { settings: 'midi' },
};

const START_MIDI: ShowFix = {
  label: 'START MIDI',
  help: 'Open MIDI now — the same as opening Settings › MIDI: the MIDI ports are listed and learned controls go live (a touched fader moves its control).',
  act: 'midi-start',
};

const OPEN_DMX: ShowFix = {
  label: 'OPEN ART-NET DMX OUT',
  help: 'Open Settings › OSC & NETWORK at ART-NET DMX OUT, where the host and port the DMX routes go to are set — 255.255.255.255 reaches every node.',
  show: { settings: 'osc' }, mcp: 'set_setting {"key":"artnetHost"}',
};

const OPEN_LIGHTACT: ShowFix = {
  label: 'OPEN LIGHTACT BRIDGE',
  help: 'Open LIGHTACT BRIDGE, where ↻ reads the LightAct project again and shows the play address each timeline listens on.',
  show: { panel: 'lightact' },
};

/** A receiver's fix: its destination (by name) in OSC & NETWORK, or its app in TRANSPORT. */
function targetFix(t: Pick<ShowOscTarget, 'dest' | 'name'>): ShowFix {
  return t.dest ? openSettings('osc', `${t.name}'s host and port are set`) : openSettings('transport', `the ${t.name} app's host and port are set`);
}

const appFix = (a: Pick<ShowTransportApp, 'id' | 'name'>): ShowFix => ({ ...openSettings('transport', `the ${a.name} app's host, port and addresses are set`), mcp: `set_transport_app ${JSON.stringify({ app: a.id })}` });

/** A song's chip: the SET LIST at that song, its ⋯ menu open. */

/** "1 app is" / "2 apps are". */
const counted = (n: number, noun: string, one: string, many: string): string => `${plural(n, noun)} ${n === 1 ? one : many}`;

const sameHost = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

// ---------- IPv4 ----------

/** a dotted IPv4 address as an unsigned 32-bit number, null for anything else (a name, IPv6, a half-typed host) */
function ipv4(host: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host.trim());
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}
const maskOf = (prefix: number): number => (prefix <= 0 ? 0 : prefix >= 32 ? 0xffffffff : (0xffffffff << (32 - prefix)) >>> 0);
const sameNet = (a: number, b: number, prefix: number): boolean => ((a & maskOf(prefix)) >>> 0) === ((b & maskOf(prefix)) >>> 0);

interface NetTarget { ip: string; name: string; what: string; tab: Tab; /** `what` is plural ("the routes to Wall") */ many: boolean }

/** Where the show sends to by IPv4 address: the OSC receivers, Art-Net timecode, DMX — with what goes there and its tab. */
function netTargets(c: ShowCtx): NetTarget[] {
  const out: NetTarget[] = [];
  for (const t of c.routes.oscTargets) {
    if (ipv4(t.host) === null) continue;
    const what = !t.dest ? `play / stop for ${t.name}` : t.routes ? `the routes to ${t.name}` : 'the realtime lanes';
    out.push({ ip: t.host.trim(), name: t.name, what, tab: t.dest ? 'osc' : 'transport', many: t.dest });
  }
  if (c.S.anTcOut && c.tc.gen >= 0 && ipv4(c.S.anHost) !== null) out.push({ ip: c.S.anHost.trim(), name: 'Art-Net timecode', what: 'the Art-Net timecode', tab: 'tc', many: false });
  if (c.routes.userActive.some((r) => r.kind === 'DMX') && ipv4(c.routes.artnet.host) !== null) out.push({ ip: c.routes.artnet.host, name: 'ART-NET DMX OUT', what: 'DMX', tab: 'osc', many: false });
  return out;
}

/** 169.254.0.0/16: the address an adapter gives itself when no DHCP answers (a direct cable, a switch without a router) */
const isLinkLocal = (ip: number): boolean => ip >>> 16 === 0xa9fe;

/**
 * The subnet an adapter is on, null when it cannot be judged (down, no IPv4 address, no mask — macOS reports none). A
 * self-assigned address is on 169.254/16 whatever mask comes with it: it reaches every other self-assigned machine on
 * its cable or switch, the usual way a laptop meets a media server with no DHCP between them.
 */
function subnetOf(n: NetInterface): { addr: number; prefix: number } | null {
  const addr = n.up ? ipv4(n.address) : null;
  if (addr === null) return null;
  if (isLinkLocal(addr)) return { addr, prefix: 16 };
  return n.prefix > 0 && n.prefix <= 32 ? { addr, prefix: n.prefix } : null;
}

// ---------- ports, apps ----------

/** '' = a port packets go to as typed; else why not ("not a number" → 9000 is used, out of range → the send fails). */
function portProblem(text: string): 'nan' | 'range' | '' {
  const n = Number(text);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return '';
  // Number(port) || 9000 (routing.ts destFor, transportOut.ts): NaN and 0 fall back, anything else goes out as is
  return n ? 'range' : 'nan';
}

const APP_CMDS: TransportCmd[] = ['play', 'pause', 'stop', 'seek', 'bpm', 'song', 'layer'];

/** The songs (set-list ids, null = no song) for which every address the app would send is empty: it gets nothing then. */
function silentSends(a: ShowTransportApp): (string | null)[] {
  const cmds: TransportCmd[] = a.streamTime ? [...APP_CMDS, 'time'] : APP_CMDS;
  return a.sends.filter((s) => cmds.every((cmd) => !(s.addresses[cmd] ?? '').startsWith('/'))).map((s) => s.songId);
}

/**
 * A failed name lookup younger than this is the current state: OscRouter looks the name up again on a send, at most
 * every 30 s, and a lookup that fails can take seconds — while anything goes to it, the error is never older. An older
 * one means nothing was sent since (no retry): the name may resolve now, though the next send still starts dropped.
 */
const RESOLVE_FRESH_MS = 60_000;
/** A send error with nothing sent for longer than this may be gone (a network that came back): only the next send tells. */
const SEND_IDLE_MS = 60_000;

/** "45 s" / "12 min" */
const ago = (ms: number): string => (ms < 120_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.round(ms / 60_000)} min`);

const MIDI_DEAD = new Set(['Web MIDI unavailable in this browser', 'MIDI access denied']);
/** useMidi's status until initMidi's request answers */
const MIDI_PENDING = 'requesting MIDI access…';

/**
 * A MIDI NOTE address [0.42.0]: any address with the word NOTE, parsed or not — routeGate.ts isMidiNoteAddr (X4), as text
 * here (the registry imports no engine module). Such a route never sends a CC; one that does not parse sends nothing.
 */
const isNoteAddr = (addr: string): boolean => /\bnote\b/i.test(addr);
/** the user's MIDI CC routes: out-midi's (a MIDI NOTE route is out-midi-notes', or sends nothing at all) */
const ccRoutes = (c: ShowCtx) => c.routes.userOn.filter((r) => r.kind === 'MIDI' && !isNoteAddr(r.addr));

const OPEN_MIDI_NOTES: ShowFix = {
  label: 'OPEN SETTINGS › MIDI',
  help: 'Open Settings › MIDI, where Output device picks the port the MIDI NOTE routes and CUE OUT\'s notes play on — notes go only to the port chosen there, never to the first one.',
  show: { settings: 'midi' },
};

/**
 * BEAT GATES [0.42.0], machine health: "sent 3 openings late (up to 180 ms) and skipped 1 opening" — the openings a
 * stalled frame sent late and those it jumped (gateEdges counts openings, never closings), '' with none. `upTo` names
 * the longest such frame gap.
 */
function gateEdgeWords(g: ShowCtx['machine']['gateEdges'], upTo: boolean): string {
  const late = g.late > 0 ? `sent ${plural(g.late, 'opening')} late${upTo ? ` (up to ${fmtMs(g.longestMs)})` : ''}` : '';
  const skipped = g.skipped > 0 ? `skipped ${plural(g.skipped, 'opening')}` : '';
  return [late, skipped].filter(Boolean).join(' and ');
}

export const OUTPUTS_CHECKS: CheckDef[] = [
  {
    id: 'out-osc-unreachable', area: 'OUTPUTS', title: 'OSC to a receiver is not getting out', severity: 'problem', reads: ['routes'],
    needs: ['oscSenders'],
    gate: (c) => c.native && c.hostHas.oscListSenders && c.routes.oscTargets.length > 0 && !backupStandsDown(c),
    run: (c) => {
      const rows = c.needs.oscSenders;
      if (!rows) return skip('the host did not answer in time — CHECK NOW again');
      const hits: { t: ShowOscTarget; problem: boolean; kind: 'resolve' | 'untried' | 'refused'; sentence: string }[] = [];
      let seen = false;
      for (const t of c.routes.oscTargets) {
        const row = rows.find((s) => sameHost(s.host, t.host) && s.port === t.port);
        if (!row) continue;
        seen = true;
        // the host's own words decide the branch (OscRouter.cpp); they are never shown. lastErrorMs is when it last
        // failed (0 = a host that does not say: taken as now)
        const since = row.lastErrorMs > 0 ? c.now - row.lastErrorMs : 0;
        if (row.lastError.startsWith('host not resolvable') && since < RESOLVE_FRESH_MS) {
          hits.push({ t, problem: true, kind: 'resolve', sentence: `${t.name} (${t.key}) is a name the network cannot resolve, so every packet to it is dropped. Use the receiver's IP address.` });
        } else if (row.lastError.startsWith('host not resolvable')) {
          // not tried since: the entry stays failed until a send looks the name up again, and drops that send meanwhile
          const next = t.dest ? 'the first packets of the next send are dropped' : 'the next play or stop sent to it is dropped';
          hits.push({ t, problem: false, kind: 'untried', sentence: `${t.name} (${t.key}) could not be resolved when StruKture last tried, ${ago(since)} ago, and nothing has been sent to it since: ${next} while the name is looked up again, and every one after if it still does not resolve. Use the receiver's IP address.` });
        } else if (row.lastErrorMs > 0 && since < 60_000 && /connect failed|write failed|send returned false/.test(row.lastError)) {
          hits.push({ t, problem: false, kind: 'refused', sentence: `The network refused packets to ${t.name} (${t.key}) ${ago(since)} ago — no adapter reaches it, or the address is wrong.` });
        }
      }
      if (!seen) return skip('nothing has been sent yet — press play once, then CHECK NOW');
      if (!hits.length) return null;
      hits.sort((a, b) => Number(b.problem) - Number(a.problem));
      const problem = hits[0].problem;
      const fix = targetFix(hits[0].t);
      const other = hits.find((h) => h.t.dest !== hits[0].t.dest);
      return {
        severity: problem ? 'problem' : 'warning',
        title: `OSC to ${nameList(hits.map((h) => h.t.name))} is not getting out`,
        detail: hits.slice(0, 3).map((h) => h.sentence).join(' ') + (hits.length > 3 ? ` ${plural(hits.length - 3, 'more receiver')} too.` : ''),
        reason: hits.map((h) => `${h.t.key}:${h.kind}`).sort().join(','),
        subjects: hits.map((h) => subject('osc', h.t.key, `${h.t.name} (${h.t.key})`, targetFix(h.t))),
        fix,
        ...(other ? { also: targetFix(other.t) } : {}),
      };
    },
  },
  {
    id: 'out-dest-off-network', area: 'OUTPUTS', title: 'A receiver is on no network of this computer', severity: 'warning', reads: ['routes', 'settings', 'timecode'],
    needs: ['nets'], graceMs: 15_000,
    // macOS reports no subnet mask (OscViewerServer.cpp), so there is nothing to compare there
    gate: (c) => c.native && !c.mac && netTargets(c).length > 0,
    run: (c) => {
      const nets = c.needs.nets;
      if (!nets) return skip('the host did not answer in time — CHECK NOW again');
      const up = nets.map(subnetOf).filter((s): s is NonNullable<typeof s> => !!s);
      if (!up.length) return skip('no network adapter of this computer is up with an address — connect the show network, then CHECK NOW');
      // this computer's own addresses and its subnets' broadcasts are reached whatever the subnet
      const own = new Set<number>();
      for (const n of nets) {
        const a = ipv4(n.address);
        if (a === null) continue;
        own.add(a);
        const prefix = isLinkLocal(a) ? 16 : n.prefix;
        if (prefix > 0 && prefix < 32) own.add((a | ~maskOf(prefix)) >>> 0);
      }
      const byIp = new Map<string, { ip: string; names: string[]; whats: string[]; tab: Tab; many: boolean }>();
      for (const t of netTargets(c)) {
        const ip = ipv4(t.ip)!;
        const first = ip >>> 24;
        // loopback, the limited broadcast, multicast groups (the system picks their adapter) and 0.0.0.0
        if (first === 127 || first === 0 || ip === 0xffffffff || (first >= 224 && first <= 239) || own.has(ip)) continue;
        if (up.some((n) => sameNet(ip, n.addr, n.prefix))) continue;
        const cur = byIp.get(t.ip) ?? { ip: t.ip, names: [], whats: [], tab: t.tab, many: false };
        if (!cur.names.includes(t.name)) cur.names.push(t.name);
        if (!cur.whats.includes(t.what)) cur.whats.push(t.what);
        cur.many ||= t.many;
        byIp.set(t.ip, cur);
      }
      if (!byIp.size) return null;
      const hits = [...byIp.values()];
      const label = (h: (typeof hits)[number]) => `${nameList(h.names)} (${h.ip})`;
      const fixOf = (h: (typeof hits)[number]): ShowFix => (h.tab === 'tc'
        ? openSettings('tc', 'the Art-Net timecode output\'s host is set', DETECT)
        : h.tab === 'transport' ? openSettings('transport', `the ${h.names[0]} app's host is set`, DETECT) : openSettings('osc', `${h.names[0]}'s host is set`, DETECT));
      const one = hits.length === 1;
      const whats = [...new Set(hits.flatMap((h) => h.whats))];
      const goes = whats.length === 1 && !hits.some((h) => h.many) ? 'goes' : 'go';
      return {
        title: one ? `${label(hits[0])} is on no network of this computer` : `${nameList(hits.map(label))} are on no network of this computer`,
        detail: `This computer has no network on ${one ? `${hits[0].ip}'s subnet` : `the subnets of ${nameList(hits.map((h) => h.ip), 3)}`}, so ${nameList(whats, 3)} ${goes} nowhere — is the show network cable in, or the Wi-Fi on another network? ACKNOWLEDGE it if a router reaches ${one ? 'it' : 'them'}.`,
        subjects: hits.map((h) => subject('net', h.ip, label(h), fixOf(h))),
        fix: fixOf(hits[0]),
      };
    },
  },
  {
    id: 'out-port-invalid', area: 'OUTPUTS', title: 'A receiver has a port that is not 1–65535', severity: 'warning', reads: ['routes', 'settings'],
    gate: (c) => c.routes.oscTargets.some((t) => t.dest) || c.routes.apps.some((a) => a.on && !a.chase && !a.api),
    run: (c) => {
      const hits: { id: string; name: string; port: string; kind: 'nan' | 'range'; fix: ShowFix }[] = [];
      for (const t of c.routes.oscTargets) {
        if (!t.dest) continue;
        const kind = portProblem(t.portText);
        if (kind) hits.push({ id: `dest:${t.name}`, name: t.name, port: t.portText, kind, fix: { ...targetFix(t), mcp: `set_destination ${JSON.stringify({ destination: t.name })}` } });
      }
      for (const a of c.routes.apps) {
        if (!a.on || a.chase || a.api) continue;
        const kind = portProblem(a.portText);
        if (kind) hits.push({ id: `app:${a.id}`, name: a.name, port: a.portText, kind, fix: appFix(a) });
      }
      if (!hits.length) return null;
      const sentence = (h: (typeof hits)[number]) => `${h.name}'s port is "${h.port}": ${h.kind === 'nan' ? 'not a number, so StruKture sends to port 9000 instead' : 'not a UDP port, so packets to it fail'}.`;
      return {
        title: hits.length === 1 ? `${hits[0].name} has a port that is not 1–65535` : `${nameList(hits.map((h) => h.name))} have a port that is not 1–65535`,
        detail: `${hits.slice(0, 3).map(sentence).join(' ')}${hits.length > 3 ? ` ${plural(hits.length - 3, 'more receiver')} too.` : ''} Type the receiver's port.`,
        reason: hits.map((h) => `${h.id}:${h.kind}`).sort().join(','),
        subjects: hits.map((h) => subject('port', h.id, `${h.name} · port ${h.port || '(empty)'}`, h.fix)),
        fix: hits[0].fix,
      };
    },
  },
  {
    id: 'out-dmx', area: 'OUTPUTS', title: 'DMX is not going out', severity: 'problem', reads: ['routes'],
    // a send error can be one dropped frame: it has to hold for a moment; a host that cannot be sent to counts at once
    graceMs: (f) => (f.reason === 'send' ? 3000 : 0),
    // the example DMX route ships off: only DMX routes the user switched on
    gate: (c) => c.routes.userOn.some((r) => r.kind === 'DMX') && !backupStandsDown(c),
    run: (c) => {
      const host = c.routes.artnet.problem !== '';
      const send = !host && c.native && c.routes.artnetStats.error !== '';
      if (!host && !send) return null;
      const routes = c.routes.userOn.filter((r) => r.kind === 'DMX');
      const on = `${counted(routes.length, 'DMX route', 'is', 'are')} on`;
      const subjects = routes.map((r) => routeSubject(r, { label: 'SHOW ROUTE', help: 'Open ROUTING and flash this route\'s row; a route of another song shows when that song is active.', show: { route: r.id } }));
      // no DMX frame goes out while ROUTING does not stream, and only a send clears the error: it is the last send's
      if (send && !c.routes.streaming) {
        const target = `${c.routes.artnet.host}:${c.routes.artnet.port}`;
        const seen = c.routes.artnetErrorSeen;
        if (seen && seen.target !== target) return skip(`the last Art-Net send failed, but ART-NET DMX OUT has been changed since — ${target} is tried on the next send: press play, then CHECK NOW`);
        // artnetStats.lastAt is when the last send answered (perf ms); before any answer, how long the error has stood
        const idle = c.routes.artnetStats.lastAt > 0 ? c.perf - c.routes.artnetStats.lastAt : seen?.ageMs ?? 0;
        if (idle >= SEND_IDLE_MS) {
          return {
            severity: 'warning', reason: 'stale',
            detail: `${on}, and the last Art-Net send, ${ago(idle)} ago, failed. Nothing has been sent since the transport stopped, so the next play shows whether the fixtures get levels now — a network or receiver that is back clears this then. 255.255.255.255 reaches every node on the network.`,
            subjects, fix: OPEN_DMX,
          };
        }
      }
      return {
        reason: host ? 'host' : 'send',
        detail: `${on}, but ${host ? 'the ART-NET DMX OUT host is empty or incomplete' : 'the last Art-Net send failed'}, so the fixtures get no levels from StruKture. 255.255.255.255 reaches every node on the network.`,
        subjects, fix: OPEN_DMX,
      };
    },
  },
  {
    // the CC routes only [0.42.0]: a MIDI NOTE route never falls back to the first port (out-midi-notes)
    id: 'out-midi', area: 'OUTPUTS', title: 'MIDI routes have no MIDI output', severity: 'problem', reads: ['routes', 'midi', 'settings'],
    gate: (c) => ccRoutes(c).length > 0,
    run: (c) => {
      const { midi, S } = c;
      // a check never starts MIDI (initMidi): until something does, there is no port list to judge
      if (!midi.started) return skip('MIDI ports are listed once MIDI starts', START_MIDI);
      const n = ccRoutes(c).length;
      const routes = `${counted(n, 'MIDI route', 'is', 'are')} on`;
      if (MIDI_DEAD.has(midi.status)) {
        return {
          reason: 'access',
          // initMidi asks once a launch: denied stays denied until StruKture restarts
          detail: `${routes}, but ${midi.status === 'MIDI access denied' ? 'MIDI access was denied, so the CCs go nowhere — StruKture asks again when it restarts' : 'this browser has no Web MIDI, so the CCs go nowhere — MIDI out needs the desktop app'}.`,
          fix: OPEN_MIDI,
        };
      }
      if (!midi.outputs.length) {
        if (midi.status === MIDI_PENDING) return skip('MIDI is still opening its ports — CHECK NOW in a moment');
        return { reason: 'none', detail: `${routes}, but no MIDI output exists, so the CCs go nowhere — connect the interface or make a virtual MIDI port.`, fix: OPEN_MIDI };
      }
      // midiOutput and ensureMidi fall back to the first port: a missing choice, or None with several ports to pick from
      const none = !S.midiOut || S.midiOut === 'None';
      if (!none && !midi.outputs.includes(S.midiOut)) {
        return {
          severity: 'warning', reason: 'missing', title: 'MIDI routes have another port than chosen',
          detail: `The CCs go to ${midi.outputs[0]}, not ${S.midiOut}, which is not connected — possibly a port another program listens on.`,
          fix: OPEN_MIDI,
        };
      }
      if (none && midi.outputs.length > 1) {
        return {
          severity: 'warning', reason: 'first', title: 'MIDI routes have no MIDI output chosen',
          detail: `The CCs go to ${midi.outputs[0]}, the first of ${plural(midi.outputs.length, 'MIDI port')}, because MIDI output is None — possibly a port another program listens on.`,
          fix: OPEN_MIDI,
        };
      }
      return null;
    },
  },
  {
    // MIDI NOTE routes [0.42.0]: notes go to Settings › MIDI › Output device by its exact name (noteOut.ts notePort) —
    // never to the first port, so None or a port not connected plays nothing. out-midi's branches before that (X6). CUE OUT's
    // notes go the same way (cueOut.ts) [0.64.0]
    id: 'out-midi-notes', area: 'OUTPUTS', title: 'MIDI NOTE routes have no MIDI output — they play nothing', severity: 'problem', reads: ['routes', 'midi', 'settings'],
    gate: (c) => c.S.cueMidiOn || c.routes.userOn.some((r) => r.midiNote !== null),
    run: (c) => {
      const { midi, S } = c;
      if (!midi.started) return skip('MIDI ports are listed once MIDI starts', START_MIDI);
      const n = c.routes.userOn.filter((r) => r.midiNote !== null).length;
      const routes = !S.cueMidiOn ? `${counted(n, 'MIDI NOTE route', 'is', 'are')} on`
        : `${n ? `${plural(n, 'MIDI NOTE route')} and ` : ''}CUE OUT's MIDI notes are on`;
      const alone = n ? {} : { title: 'CUE OUT\'s MIDI notes have no MIDI output — they play nothing' };
      if (MIDI_DEAD.has(midi.status)) {
        return { ...alone, reason: 'access', detail: `${routes}, but ${midi.status === 'MIDI access denied' ? 'MIDI access was denied' : 'this browser has no Web MIDI'}, so no note goes out.`, fix: OPEN_MIDI_NOTES };
      }
      if (!midi.outputs.length) {
        if (midi.status === MIDI_PENDING) return skip('MIDI is still opening its ports — CHECK NOW in a moment');
        return { ...alone, reason: 'none', detail: `${routes}, but no MIDI output exists, so no note goes out — connect the interface or make a virtual MIDI port.`, fix: OPEN_MIDI_NOTES };
      }
      if (!S.midiOut || S.midiOut === 'None') {
        return {
          ...alone, reason: 'unset',
          detail: `${routes}, but Settings › MIDI › Output device is None — notes never go to a port you did not choose, so ${n === 1 && !S.cueMidiOn ? 'it plays' : 'they play'} nothing. Pick the port the instrument or desk listens on.`,
          fix: OPEN_MIDI_NOTES,
        };
      }
      if (!midi.outputs.includes(S.midiOut)) {
        return { ...alone, reason: 'missing', detail: `${routes}, but ${S.midiOut} is not connected — no note goes out until it is.`, fix: OPEN_MIDI_NOTES };
      }
      return null;
    },
  },
  {
    id: 'out-app-not-reaching', area: 'OUTPUTS', title: 'A transport app will not get play / stop', severity: 'problem', reads: ['routes', 'songs', 'integrations'],
    // LightAct's API is connecting, or LightAct opening a project: that passes
    graceMs: (f) => (f.reason?.split(',').every((r) => r.endsWith(':api')) ? 5000 : 0),
    // every app a new project carries ships off
    gate: (c) => c.routes.apps.some((a) => a.on && !a.chase) && !backupStandsDown(c),
    run: (c) => {
      const songName = (id: string | null) => (id ? c.songs.list.find((s) => s.id === id)?.name ?? id : 'no song');
      const hits: { a: ShowTransportApp; problem: boolean; why?: 'api'; sentence: string }[] = [];
      for (const a of c.routes.apps) {
        if (!a.on || a.chase) continue;
        if (a.api) {
          const b = c.integrations.lightactApiBlocked.find((x) => x.appId === a.id);
          if (b) hits.push({ a, problem: true, why: 'api', sentence: `${a.name} is set to API and gets no play, pause, stop or seek: ${b.why}.` });
          continue;
        }
        if (a.hostProblem !== '') {
          const host = a.host.trim();
          hits.push({ a, problem: true, sentence: host ? `${a.name}'s host "${host}" cannot be sent to (${a.hostProblem}), so play, pause, stop, seek and cues never reach it.` : `${a.name} has no host, so play, pause, stop, seek and cues never reach it.` });
          continue;
        }
        // a timeline that owns the app's transport (RESOLUME TIMELINE LIVE) sends instead; a Custom app may leave some addresses empty
        if (a.owned) continue;
        const silent = silentSends(a);
        if (!silent.length) continue;
        const forSongs = a.perSong ? ` for ${nameList(silent.map(songName), 3)}` : '';
        hits.push({ a, problem: false, sentence: `${a.name} is on, but every address it sends is empty${forSongs}, so it gets nothing.` });
      }
      if (!hits.length) return null;
      hits.sort((x, y) => Number(y.problem) - Number(x.problem));
      return {
        severity: hits[0].problem ? 'problem' : 'warning',
        title: `${nameList(hits.map((h) => h.a.name))} will not get play / stop`,
        detail: hits.slice(0, 3).map((h) => h.sentence).join(' ') + (hits.length > 3 ? ` ${plural(hits.length - 3, 'more app')} too.` : ''),
        reason: hits.map((h) => `${h.a.id}:${h.why ?? (h.problem ? 'host' : 'empty')}`).sort().join(','),
        subjects: hits.map((h) => subject('app', h.a.id, h.a.name, appFix(h.a))),
        fix: appFix(hits[0].a),
      };
    },
  },
  {
    id: 'out-lightact-play-address', area: 'OUTPUTS', title: 'LightAct will not hear play / stop for some songs', severity: 'problem', reads: ['routes', 'songs', 'integrations'],
    gate: (c) => c.routes.apps.some((a) => a.on && !a.chase && !a.api && a.preset === 'lightact') && !backupStandsDown(c),
    run: (c) => {
      const la = c.integrations.lightact;
      if (!la || !la.read) return skip('LightAct play addresses — read the LightAct project in LIGHTACT BRIDGE (↻) to check them', OPEN_LIGHTACT);
      const songs = la.mismatched.map((id) => c.songs.list.find((s) => s.id === id)).filter((s): s is NonNullable<typeof s> => !!s);
      if (!songs.length) return null;
      const n = songs.length;
      const subjects: ShowSubject[] = songs.map((s) => songSubject(s, inSetList(s, 'its play / pause / stop addresses are in Settings › TRANSPORT under LightAct › PER-SONG')));
      return {
        title: `LightAct will not hear play / stop for ${plural(n, 'song')}`,
        detail: `For ${nameList(songs.map((s) => s.name), 3)}, the LightAct timeline listens on a different play / pause / stop address than StruKture sends, so ${n === 1 ? 'that timeline stays' : 'those timelines stay'} stopped. This reads the LightAct project as it was last saved.`,
        subjects,
        fix: openSettings('transport', 'each song\'s LightAct play / pause / stop address is typed under LightAct › PER-SONG'),
        also: OPEN_LIGHTACT,
      };
    },
  },
  {
    // LIGHTACT API: only information while the row is on OSC, which does not use it; on API such a song plays nothing there, and a cue trigger with no section fires nothing
    id: 'out-lightact-api-timelines', area: 'OUTPUTS', title: 'Songs with no sure LightAct timeline', severity: 'info', reads: ['songs', 'integrations'],
    gate: (c) => !!c.integrations.lightactApi && !backupStandsDown(c),
    run: (c) => {
      const api = c.integrations.lightactApi;
      if (!api) return null;
      const of = (ids: string[]) => c.songs.list.filter((s) => ids.includes(s.id));
      const none = of(api.none), several = of(api.several), confirm = of(api.confirm), all = [...none, ...several, ...confirm], cues = of(api.cues);
      if (!all.length && !cues.length) return null;
      const names = (l: typeof all) => nameList(l.map((s) => s.name), 3);
      const parts = [
        none.length ? `no timeline is named like ${names(none)}` : '',
        several.length ? `more than one${none.length ? '' : ' timeline'} is named like ${names(several)}` : '',
        confirm.length ? `only part of a name fits ${names(confirm)}` : '',
      ].filter(Boolean);
      const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
      const cueWords = cues.length ? `cue trigger fires the one section with its cue number. In the project LightAct has open, no single section fits a cue trigger of ${nameList(cues.map((s) => s.name), 3)}.` : '';
      if (!all.length) return {
        severity: 'warning' as const,
        title: `${plural(cues.length, 'song has', 'songs have')} a cue trigger that fires nothing in LightAct`,
        detail: `The LightAct row is set to API, where a ${cueWords}`,
        subjects: cues.map((s) => songSubject(s)),
        fix: openSettings('transport', 'each cue trigger says why under the LightAct row › ▾ SONGS › ▾ CUES'),
      };
      return {
        ...(api.drives && { severity: 'warning' as const }),
        title: `${plural(all.length, 'song has', 'songs have')} no sure LightAct timeline`,
        detail: `In the project LightAct has open, ${list}. ${api.drives ? `The LightAct row is set to API, so nothing plays in LightAct for ${all.length === 1 ? 'this song' : 'these songs'}.` : 'What StruKture sends LightAct does not depend on it.'}${cueWords && ` A ${cueWords}`}`,
        subjects: [...all, ...cues.filter((s) => !all.includes(s))].map((s) => songSubject(s)),
        fix: openSettings('transport', `each song's timeline is confirmed or picked under the LightAct row › ▾ SONGS${cues.length ? ', and its cue triggers are under ▾ CUES there' : ''}`),
      };
    },
  },
  {
    // STRUKTURE SYNC LOCK: only what a person has to look at; the rest it puts right by itself
    id: 'out-lightact-sync-lock', area: 'OUTPUTS', title: 'LightAct is not in step with the song', severity: 'warning', reads: ['integrations'],
    gate: (c) => c.integrations.lightactLock.length > 0 && !backupStandsDown(c),
    run: (c) => {
      const { lightactLock, lightactApiBlocked } = c.integrations;
      // (nothing can go to it: that has a finding of its own)
      const l = lightactLock.find((x) => (x.phase === 'lost' || x.phase === 'still' || x.phase === 'silent') && !lightactApiBlocked.some((b) => b.appId === x.appId));
      if (!l) return null;
      const line = l.timeline ? `"${l.timeline}"` : 'its timeline';
      const far = l.off === null ? '' : `, now ${Math.abs(l.off).toFixed(2)} s ${l.off < 0 ? 'behind' : 'ahead of'} the song`;
      const said = l.phase === 'lost' ? { title: `${l.name} does not stay in step with the song`, detail: `STRUKTURE SYNC LOCK put ${line} right three times and it is off again${far}. It is left alone until the next play or jump, so that the picture does not keep jumping.` }
        : l.phase === 'still' ? { title: `${l.name} stands still while the song plays`, detail: `${line} was paused or stopped in LightAct itself, or this computer has just taken over as LIVE. STRUKTURE SYNC LOCK leaves it as it is; PAUSE and PLAY in StruKture start it again.` }
        : { title: `${l.name} does not say where it is`, detail: 'It takes commands, but has not told StruKture its time for more than a second, so STRUKTURE SYNC LOCK cannot keep it in step. It goes on by itself when LightAct answers.' };
      return { ...said, reason: `${l.appId}:${l.phase}`, fix: openSettings('transport', 'the LightAct row says how STRUKTURE SYNC LOCK stands') };
    },
  },
  {
    // the page's own pauses (machine health's frame gaps) while the show streams [0.40.0]: a NOT READY needs a pattern
    // while StruKture's own transport plays — pauses from an edit, a song loading or SHOW CHECK itself stay a warning
    id: 'sys-ui-stall', area: 'OUTPUTS', title: 'StruKture paused while the show was running', severity: 'warning', reads: ['machine', 'routes', 'timecode', 'settings', 'transport'],
    gate: (c) => c.native && outputsInUse(c) && !backupStandsDown(c),
    run: (c) => {
      const m = c.machine;
      const ps = m.pauses;
      const untagged = ps.filter((p) => !p.cause);
      const n = ps.length;
      const L = Math.max(m.longestMs, ...m.rateSkips.map((r) => r.longestMs));
      const rates = m.rateSkips.filter((r) => r.longestMs >= PAUSE_MS);
      const live = c.routes.streaming && c.transport.playing;
      const long = live && untagged.filter((p) => p.playing && p.ms >= PAUSE_PROBLEM_MS && c.perf - p.at <= PAUSE_PATTERN_MS).length >= 2;
      const many = live && untagged.filter((p) => p.playing).length >= PAUSE_PROBLEM_COUNT;
      // BEAT GATES [0.42.0]: gate edges a stalled frame sent late or skipped are said whenever there are any (X31) — a
      // frame 100 ms late is no pause here, but a beat-gated cue it carried came in late
      const g = m.gateEdges;
      const gates = g.late + g.skipped > 0;
      if (!(long || many || L >= PAUSE_WARN_MS || n >= PAUSE_WARN_COUNT)) {
        if (!gates) return null;
        return {
          reason: 'gates', title: 'Beat gates went out late while the show ran',
          detail: `In the last minute StruKture drew a frame up to ${fmtMs(g.longestMs)} after the one before while the show ran, and BEAT GATES in ROUTING ${gateEdgeWords(g, false)}: a gate opens and closes on the frame its beat falls in, so what those routes drive came in late${g.skipped > 0 ? ' or not at all' : ''}. The music keeps playing.${stallAdvice(c)}`,
          fix: MACHINE_FIX_GUIDE,
        };
      }
      const follow = c.tc.autoChase ? ', and FOLLOW reacts late' : '';
      const k = Math.max(1, n);
      const times = k === 1 ? 'once' : k === 2 ? 'twice' : `${k} times`;
      const sent = rates.reduce((s, r) => s + r.skipped, 0);
      const causes = pauseCauses(c);
      const loadLabel = ps.find((p) => p.cause === 'load')?.label ?? 'a song loaded';
      const tagged = [
        causes.edit > 0 && `${causes.edit} of them while you edited`,
        causes.load > 0 && `${causes.load} while ${loadLabel}`,
        causes.check > 0 && `${causes.check} while SHOW CHECK ran`,
      ].filter((x): x is string => !!x);
      return {
        severity: long || many ? 'problem' : 'warning', reason: long ? 'long' : many ? 'many' : 'pauses',
        ...(long || many ? { title: 'StruKture keeps pausing while the show runs' } : {}),
        detail: `In the last minute StruKture paused ${times} while the show ran — the longest for ${fmtMs(L)}. While it pauses, routes without their own RATE send nothing: the lights and video that follow them hold, then jump${follow}.`
          + (rates.length ? ` Destinations with their own RATE (${nameList(rates.map((r) => r.dest))}) skipped ${plural(sent, 'send')} as well.` : '')
          + (gates ? ` BEAT GATES in ROUTING ${gateEdgeWords(g, true)}.` : '')
          + ' The music keeps playing.'
          + (tagged.length ? ` ${nameList(tagged, 3)} — those alone never make the show NOT READY.` : '')
          + stallAdvice(c),
        ...(L >= PAUSE_PROBLEM_MS
          ? { fix: { label: 'WHY (LOG)', show: { logFilter: 'paused for' }, help: 'Open the LOG filtered to StruKture\'s pauses — each line says when it happened, at which song position, how long, and what it was doing.' }, also: MACHINE_FIX_GUIDE }
          : { fix: MACHINE_FIX_GUIDE }),
      };
    },
    graceMs: 0, holdMs: 0, live: true,
  },
  {
    // drawing under 10 frames a second for half the time the show streamed [0.40.0]: no pause, but the routes step, and
    // the engine's answers cannot be measured meanwhile (machine health masks them all). A check of its own beside the
    // pauses', so each has its own ACKNOWLEDGE: leaving one for tonight never silences the other
    id: 'sys-ui-slow', area: 'OUTPUTS', title: 'StruKture draws slowly while the show runs', severity: 'warning', reads: ['machine', 'routes', 'timecode', 'settings'],
    gate: (c) => c.native && outputsInUse(c),
    run: (c) => {
      const m = c.machine;
      if (!(m.streamedMs >= HOST_MIN_STREAMED_MS && m.slowMs >= SLOW_WARN_SHARE * m.streamedMs)) return null;
      const follow = c.tc.autoChase ? ', and FOLLOW reacts late' : '';
      return {
        detail: `In the last minute StruKture drew fewer than 10 frames a second for ${fmtMs(m.slowMs)} of the ${fmtMs(m.streamedMs)} the show ran. Routes without their own RATE send once a frame, so the lights and video that follow them step instead of moving smoothly${follow}. The engine's answer times cannot be measured meanwhile: the window itself holds every answer up.${stallAdvice(c)}`,
        fix: MACHINE_FIX_GUIDE,
      };
    },
    graceMs: 0, holdMs: 0, live: true,
  },
  {
    // StruKture's engine answering late (machine health's round trips; SHOW CHECK's own file pass and song loads are
    // masked), and incoming OSC the host dropped [0.40.0]
    id: 'sys-host-slow', area: 'OUTPUTS', title: 'StruKture\'s engine is answering late', severity: 'warning', reads: ['machine', 'routes', 'timecode', 'settings', 'integrations'],
    gate: (c) => c.native && (outputsInUse(c) || c.integrations.oscIn.on || c.integrations.audioSlice.on),
    run: (c) => {
      const m = c.machine;
      const h = m.host;
      const enough = m.streamedMs >= HOST_MIN_STREAMED_MS && h.samples >= HOST_MIN_SAMPLES;
      const bad = enough && c.routes.streaming && (h.p95Ms >= HOST_PROBLEM_P95 || h.maxMs >= HOST_PROBLEM_MAX);
      const slow = enough && (h.p95Ms >= HOST_WARN_P95 || h.maxMs >= HOST_WARN_MAX);
      const incoming = c.integrations.oscIn.on;
      const as = c.integrations.audioSlice.on;
      const d = m.oscInDropped;
      const dropped = d > 0 && (incoming || as);
      if (!slow && !bad && !dropped) return null;
      const lost = `${plural(d, 'incoming OSC message')} — more arrived at once than it could pass on${incoming ? ', so OSC COMMANDS › INCOMING may have missed commands' : ''}${as ? `${incoming ? ' and' : ', so'} AudioSlice lanes missed values` : ''}.`;
      const fix: Pick<RawFinding, 'fix' | 'also'> = dropped && incoming
        ? { fix: { label: 'OPEN OSC COMMANDS', act: 'osc-incoming-view', help: 'Open OSC COMMANDS on INCOMING, where every message that arrives is listed with its sender — a sender that floods StruKture shows there.' }, also: MACHINE_FIX_GUIDE }
        : { fix: MACHINE_FIX_GUIDE };
      if (!slow && !bad) {
        return {
          reason: 'dropped', title: 'Incoming OSC was dropped',
          detail: `StruKture's engine dropped ${lost} A sender that floods StruKture causes it — OSC COMMANDS › INCOMING lists what arrives.`,
          ...fix,
        };
      }
      return {
        severity: bad ? 'problem' : 'warning', reason: `${bad ? 'bad' : 'slow'}${dropped ? '+dropped' : ''}`,
        ...(bad ? { title: 'StruKture\'s engine is answering late while the show runs' } : {}),
        detail: `StruKture's engine — the desktop side that sends every OSC packet and reads the timecode — took up to ${fmtMs(h.maxMs)} to answer in the last minute, and ${fmtMs(h.p95Ms)} or more one time in twenty. OSC leaves late and in bunches meanwhile, and FOLLOW and the timecode readouts lag.`
          + (h.tcSlowShare >= 0.05 ? ` ${pct(h.tcSlowShare)} % of its timecode answers took longer than 60 ms, which timecode out's drift correction needs (the TIMECODE panel's IN SYNC dot shows it).` : '')
          + (dropped ? ` It also dropped ${lost}` : '')
          + `${heavySentence(c)} Close programs the show does not need.`,
        ...fix,
      };
    },
    graceMs: 10000, holdMs: 30000, live: true,
  },
];
