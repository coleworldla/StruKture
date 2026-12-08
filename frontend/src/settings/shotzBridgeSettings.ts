/**
 * Settings › SHOTZ BRIDGE [0.51.0]: the switch, the network (THIS COMPUTER ONLY by default), the port, routed computers,
 * the token (shown as its last 4 characters: COPY, SHOW, NEW TOKEN, SET TOKEN), CLEAR LOCKOUTS, what listens and who is
 * connected. These settings belong to this computer, not the project (prefs); BACKUP copies none of them; no MCP tool
 * reaches them. Every change goes through engine/shotzBridgeStore.ts.
 */
import { invoke, isNative } from '@/bridge/juce';
import { usePrefs } from '@/persist/prefs';
import { dirname, join } from '@/persist/fs';
import { log } from '@/log/log';
import { useMcp } from '@/engine/mcpStore';
import { clearShotzLockouts, useShotzLink } from '@/engine/shotzBridgeLink';
import {
  askNewShotzToken, copyShotzToken, refreshShotzNetworks, setShotzBridgeNet, setShotzBridgeOn, setShotzTokenText, showShotzToken, useShotzBridge,
} from '@/engine/shotzBridgeStore';
import { maskShotzToken, SHOTZ_BRIDGE_DEFAULT_PORT, SHOTZ_HEARD_SEC, SHOTZ_RETRY_START_CODES, shotzRefusalText, type ShotzConnection } from '@/engine/shotzBridgeProtocol';
import type { SettingsRow } from './settings';

/** The guide's SHOTZ BRIDGE chapter (docs/USER_GUIDE.md) */
export const SHOTZ_BRIDGE_GUIDE_ANCHOR = 'shotz-bridge--shotz-follows-the-playhead-and-cuts-cameras-0510';

type Head = (label: string) => SettingsRow;
type Note = (label: string) => SettingsRow;
type Stat = (label: string, val: string, fg?: string) => SettingsRow;

const OK = '#6ee7b7', WARN = '#ffc94d', BAD = '#f36f7c', GREY = '#8a90a0';

/** One connection as Settings lists it: host, address, SHOTZ version, FEEDER or watches, TEST CLIENT, what it follows, its clock, its status. */
export function shotzConnectionText(c: ShotzConnection): string {
  const follow = !c.follow ? '' : c.follow.state === 'following' ? (c.follow.thisComputer ? 'follows this computer' : 'follows another StruKture')
    : c.follow.state === 'held' ? `holds${c.follow.why ? `: ${c.follow.why}` : ''}` : c.follow.state;
  const rtt = c.clock?.rttMs != null && Number.isFinite(c.clock.rttMs) ? `CLOCK RTT ${c.clock.rttMs.toFixed(1)} ms` : 'CLOCK —';
  return [
    `${c.host || c.address} · ${c.address}`,
    `${c.app || 'SHOTZ'} ${c.version}`.trim(),
    c.feeder ? 'FEEDER' : c.asksFeed ? 'watches (asks to feed)' : 'watches',
    ...(c.fake ? ['TEST CLIENT'] : []),
    ...(follow ? [follow] : []),
    rtt,
    `${c.statusPerSec} status/s · ${c.cuts} cuts`,
  ].join(' · ');
}

export function shotzBridgeRows(head: Head, note: Note, stat: Stat): SettingsRow[] {
  const pf = usePrefs.getState().shotzBridge;
  const v = useShotzBridge.getState();
  const link = useShotzLink.getState();
  const st = link.status;
  const nets = link.interfaces;
  const native = isNative();
  const now = Date.now();
  const conns = st?.connections ?? [];
  const known = pf.iface === 'all' || pf.iface === '127.0.0.1' || nets.some((n) => n.address === pf.iface);
  const opts = [
    { v: '127.0.0.1', name: 'THIS COMPUTER ONLY' },
    ...[...nets].sort((a, b) => Number(b.suggested) - Number(a.suggested)).map((n) => ({ v: n.address, name: `${n.name || 'Adapter'} — ${n.address}${n.kind === 'wifi' ? ' (Wi-Fi)' : n.kind === 'virtual' ? ' (virtual)' : n.linkLocal ? ' (link-local)' : ''}${n.suggested ? ' (suggested)' : ''}` })),
    { v: 'all', name: 'ALL ADAPTERS' },
    ...(known ? [] : [{ v: pf.iface, name: `${pf.iface} (not up)` }]),
  ];
  const where = !st?.running ? '' : st.interface === '127.0.0.1' ? 'this computer only' : st.interface === 'all' ? 'every adapter' : `${st.interfaceName || st.interface} and this computer`;
  const status = st?.running
    ? stat('Status', `LISTENING · ${st.listening.join(' · ')} · ${conns.length} SHOTZ connected · serves ${st.role.serves === 'transport' ? 'the playhead' : `its mirror (${st.role.role}, held)`}${st.adapterDown ? ' · the adapter is down' : ''}`, st.adapterDown ? WARN : OK)
    : pf.on ? stat('Status', `NOT LISTENING · ${st?.error || (native ? 'starting…' : 'runs in the desktop app')}${st && SHOTZ_RETRY_START_CODES.includes(st.errorCode) ? ' · trying again every 5 s — ↻ REFRESH NETWORKS tries now' : ''}`, BAD)
    : stat('Status', 'OFF', GREY);
  const shown = now < v.tokenShownUntil && v.shownToken;
  const tokenText = shown ? v.shownToken : st?.tokenTail ? maskShotzToken(st.tokenTail) : '(made when the bridge first starts)';
  const reach = st?.running ? [...st.addresses.filter((a) => a !== '127.0.0.1').map((a) => `${a}:${st.port}`), `127.0.0.1:${st.port} from this computer`].join(' · ') : '—';
  const connRows: SettingsRow[] = conns.length
    ? conns.map((c, i) => stat(i === 0 ? 'SHOTZ' : '', shotzConnectionText(c), c.helloAgoSec != null && c.helloAgoSec > SHOTZ_HEARD_SEC ? WARN : c.feeder ? OK : '#7dd8ff'))
    : [stat('SHOTZ', `none connected${st?.lastRefused ? ` · last refused ${st.lastRefused.address}: ${shotzRefusalText(st.lastRefused.code)}` : ''}`, GREY)];
  const revealKit = () => {
    const script = useMcp.getState().scriptPath;
    if (!script) { log('warn', 'shotz', 'Settings › SHOTZ BRIDGE — the Helpers folder is known once the MCP status has been read: open Settings › MCP once, then REVEAL TEST KIT'); return; }
    void invoke('revealPath', [join(dirname(script), 'shotz', 'shotz_bridge_fake.py')]).catch(() => undefined);
  };
  return [
    head('SHOTZ BRIDGE — SHOTZ follows the playhead and sends its camera cuts back'),
    note('SHOTZ, the multicam previz and show-control app, connects to this bridge from this computer or another one on the show network: it follows the playhead StruKture plays (the song by its id and audio, the exact rate, pauses and song switches at once, the BACKUP role) and sends its program camera, its cuts and what comes next back for the SHOTZ plugin. Nothing SHOTZ sends moves StruKture: no playhead, song, set list or setting. Nothing listens until you switch it on; SHOTZ connects to StruKture, never the other way.'),
    note('SHOTZ on this computer finds the bridge by itself. From another computer, type this computer\'s address and port in SHOTZ and paste the token. With BACKUP: switch the bridge on on both computers, with the same token (SET TOKEN).'),
    { kind: 'toggle', label: 'SHOTZ bridge', val: pf.on, set: () => { void setShotzBridgeOn(!pf.on); }, machine: true,
      desc: !native ? 'runs in the desktop app' : pf.on ? (st?.running ? `on — listening on ${where}, port ${st.port}` : 'on — not listening, see Status') : 'off — nothing listens; switching it on serves THIS COMPUTER ONLY unless you pick the show network below' },
    { kind: 'select', label: 'Network', opts, val: pf.iface, set: (x) => { void setShotzBridgeNet({ iface: x, ifaceName: nets.find((n) => n.address === x)?.name ?? '' }); }, machine: true,
      desc: 'THIS COMPUTER ONLY serves a SHOTZ on this computer (the default). For SHOTZ on another computer pick the show network\'s adapter; ALL ADAPTERS also listens on Wi-Fi and VPNs. The bridge always listens on this computer as well. Changing it restarts the bridge; SHOTZ reconnects by itself' },
    { kind: 'text', label: 'Port', w: '90px', val: String(pf.port), commit: 'blur', machine: true,
      set: (x) => { if (x.trim() && Number(x) !== pf.port) void setShotzBridgeNet({ port: Number(x) }); },
      desc: `TCP, ${SHOTZ_BRIDGE_DEFAULT_PORT} unless another program has it — type the same port in SHOTZ (restarts the bridge). The other tabs refuse 47970 and 47979, not a port moved off it: whichever starts second then fails with “port in use”` },
    { kind: 'toggle', label: 'Allow routed computers', val: pf.allowRouted, set: () => { void setShotzBridgeNet({ allowRouted: !pf.allowRouted }); }, machine: true,
      desc: 'accept a SHOTZ that is not on the chosen network\'s own subnet (one reached through a router or a VPN) — off, StruKture refuses it, and switching it off closes one already connected that way' },
    stat('Token', tokenText, shown ? '#7dd8ff' : GREY),
    { kind: 'action', label: '⧉ COPY TOKEN', act: () => { void copyShotzToken(); }, machine: true,
      help: 'Copy the whole SHOTZ BRIDGE token without showing it, to paste into SHOTZ on another computer (SHOTZ on this computer reads it by itself). Lifts every lockout.' },
    { kind: 'action', label: '👁 SHOW TOKEN', act: () => { void showShotzToken(); }, machine: true,
      help: 'Show the whole token for 10 seconds, to type it into SHOTZ by hand. Keep it off screen shares and front-of-house monitors. Lifts every lockout.' },
    { kind: 'action', label: now < v.tokenConfirmUntil ? '↻ NEW TOKEN — CLICK AGAIN TO CONFIRM' : '↻ NEW TOKEN', act: () => { void askNewShotzToken(); }, machine: true,
      help: 'Make a new token: every SHOTZ connected now is let go and pairs again only with the new one — do it after a guest computer was on the show network. With BACKUP, SET TOKEN the new one on the other computer too. Click twice — the second click within 4 s confirms.' },
    { kind: 'text', label: 'Set token', w: '260px', val: '', commit: 'blur', machine: true, set: (x) => { if (x.trim()) void setShotzTokenText(x); },
      desc: 'type the other computer\'s token (a BACKUP pair: both computers hold the same one, so SHOTZ keeps one) — every SHOTZ connected is let go and pairs again with it' },
    { kind: 'action', label: '⊘ CLEAR LOCKOUTS', act: () => { void clearShotzLockouts().then(() => log('info', 'shotz', 'Settings › SHOTZ BRIDGE — lockouts cleared')); }, machine: true,
      help: 'A computer that sent 5 wrong tokens in a minute is ignored for 60 s (on this computer, only the program that did it). Clear it now, after fixing the token in SHOTZ.' },
    status,
    ...connRows,
    stat('Reach it at', reach),
    ...(st?.running && st.statusIn.lines > 0 ? [stat('Status in', `${st.statusIn.lines} lines · ${st.statusIn.msgs} messages${st.statusIn.dropped ? ` · ${st.statusIn.dropped} over the rate` : ''}${st.statusIn.bad ? ` · ${st.statusIn.bad} unusable` : ''}${st.statusIn.notFeeder ? ` · ${st.statusIn.notFeeder} from a SHOTZ that does not feed` : ''}${st.plugin.on ? '' : ' · no SHOTZ plugin is on: they reach no lane'}`, st.plugin.on ? GREY : WARN)] : []),
    ...(native ? [
      { kind: 'action', label: '📁 REVEAL TEST KIT', act: revealKit,
        help: 'Open Helpers\\shotz: shotz_bridge_fake.py is a pretend SHOTZ that checks the network, the token and the playhead from the SHOTZ computer (python shotz_bridge_fake.py --seconds 20 --check); SHOTZ_BRIDGE_PROTOCOL.md is what SHOTZ speaks.' } as SettingsRow,
      { kind: 'action', label: '↻ REFRESH NETWORKS', act: () => { void refreshShotzNetworks(); },
        help: 'List this computer\'s network adapters again (after plugging in a cable or joining a network). With the bridge on but not listening, it also tries to start it now instead of at the next 5-second try.' } as SettingsRow,
    ] : []),
    note('Windows: an install for all users already lets StruKture through the firewall; otherwise allow StruKture when Windows asks (tick Public too when the show network shows as Public). The token itself never travels — SHOTZ proves it holds it — but the playhead and SHOTZ\'s status go by in clear text, as OSC and Art-Net do. Keep the show network to the show, and make a NEW TOKEN after a guest computer was on it.'),
  ];
}
