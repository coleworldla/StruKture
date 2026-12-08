/**
 * Settings › WEB REMOTE [0.44.0]: the phone page's server — the switch, the network, the port, VIEW ONLY or CONTROL,
 * the PIN (hidden until SHOW PIN), the phones seen, FORGET PHONES — and PHONE ALERTS (ntfy). These settings belong to this
 * computer, not the project (prefs). No MCP tool reaches them: a model never switches the remote on or reads the PIN.
 */
import { isNative } from '@/bridge/juce';
import { usePrefs, setPhoneAlertPrefs } from '@/persist/prefs';
import { log } from '@/log/log';
import { useOscViewer } from '@/engine/oscViewerStore';
import {
  forgetWebRemotePhones, newWebRemotePin, PHONE_LIVE_MS, setWebRemoteAccess, setWebRemoteNetwork, setWebRemoteOn, setWebRemotePort, setWebRemoteRouted,
  showWebRemotePin, useWebRemote, webRemoteAvailable,
} from '@/engine/webRemote';
import { sendPhoneAlert } from '@/engine/phoneAlerts';
import { NTFY_DEFAULT_SERVER, TOPIC_RE, WEB_REMOTE_DEFAULT_PORT, newAlertTopic, type PhoneAlertPrefs } from '@/engine/webRemoteProtocol';
import type { SettingsRow } from './settings';

/** The guide's WEB REMOTE chapter (docs/USER_GUIDE.md) */
export const WEB_REMOTE_GUIDE_ANCHOR = 'web-remote--a-phone-shows-and-runs-the-show-0440';

type Head = (label: string) => SettingsRow;
type Note = (label: string) => SettingsRow;
type Stat = (label: string, val: string, fg?: string) => SettingsRow;

const OK = '#6ee7b7', WARN = '#ffc94d', BAD = '#f36f7c', GREY = '#8a90a0';

function ago(ms: number): string {
  return ms < 1500 ? 'now' : ms < 60_000 ? `${Math.round(ms / 1000)} s ago` : ms < 3_600_000 ? `${Math.round(ms / 60_000)} min ago` : 'over an hour ago';
}

export function webRemoteRows(head: Head, note: Note, stat: Stat): SettingsRow[] {
  const pf = usePrefs.getState().webRemote;
  const al = usePrefs.getState().phoneAlerts;
  const st = useWebRemote.getState();
  const nets = useOscViewer.getState().networks;
  const native = isNative();
  const avail = webRemoteAvailable();
  const now = Date.now();
  const live = st.phones.filter((p) => p.agoMs < PHONE_LIVE_MS).length;

  const known = pf.iface === 'all' || pf.iface === '127.0.0.1' || pf.iface === '' || nets.some((n) => n.address === pf.iface);
  const netOpts = [
    ...(pf.iface === '' ? [{ v: '', name: '— pick the show network —' }] : []),
    ...nets.filter((n) => n.up && !n.linkLocal).map((n) => ({ v: n.address, name: `${n.name || 'Adapter'} — ${n.address}${n.kind === 'wifi' ? ' (Wi-Fi)' : n.kind === 'virtual' ? ' (virtual)' : ''}` })),
    { v: 'all', name: 'ALL ADAPTERS' },
    { v: '127.0.0.1', name: 'THIS COMPUTER ONLY' },
    ...(known ? [] : [{ v: pf.iface, name: `${pf.iface} (not up)` }]),
  ];

  const status = st.running
    ? stat('Status', `LISTENING · ${st.address === '0.0.0.0' ? 'all adapters' : st.address}:${st.port} · ${live} phone${live === 1 ? '' : 's'} connected · ${st.access === 'control' ? 'CONTROL' : 'VIEW ONLY'}`, OK)
    : pf.on ? stat('Status', `NOT LISTENING · ${st.error || (avail ? 'starting…' : native ? 'this StruKture has no WEB REMOTE' : 'runs in the desktop app')}`, BAD)
    : stat('Status', 'OFF', GREY);
  const pinShown = now < st.pinShownUntil;
  const pinText = !st.running ? '— (the remote is off)' : st.pinRetired ? 'RETIRED after 20 wrong tries — NEW PIN makes another' : pinShown ? `${st.pin.slice(0, 3)} ${st.pin.slice(3)}` : '••• •••';
  const forgetArmed = st.forgetArmedAt > 0 && now - st.forgetArmedAt <= 4000;

  const rows: SettingsRow[] = [
    head('WEB REMOTE — a phone or tablet shows the show and presses the big buttons'),
    note('A page any phone or tablet on the show network opens in its browser: the transport and timecode, the song and its sections with a countdown, the cue list, the decks DECK SYNC sees, SHOW CHECK and BACKUP — and with CONTROL, big PLAY / PAUSE / STOP, the set list, BLACKOUT and PANIC. Every button goes through the MCP layer, so the LOG has each one (“— WEB REMOTE · <phone>”), and a STANDBY computer refuses them. Nothing listens until you switch it on; a phone pairs once with the PIN below.'),
    { kind: 'toggle', label: 'Web remote', val: pf.on, set: () => { void setWebRemoteOn(!pf.on); },
      desc: !native ? 'runs in the desktop app' : pf.on ? (st.running ? `on — ${st.urls[0] ?? `port ${st.port}`} · starts with the app while on` : 'on — not listening, see Status') : 'off — nothing listens; switching it on serves the phone page on the network below' },
    { kind: 'select', label: 'Network', opts: netOpts, val: pf.iface, set: (v) => { void setWebRemoteNetwork(v, nets.find((n) => n.address === v)?.name ?? ''); },
      help: 'The adapter phones reach StruKture on. Pick the show network\'s adapter — the Wi-Fi access point the phones join must be on it. ALL ADAPTERS also listens on every other network this computer has (venue Wi-Fi, VPNs); THIS COMPUTER ONLY serves a browser on this computer. Changing it restarts the remote; paired phones reconnect by themselves.',
      desc: 'the adapter phones reach the page on — the show network, where the phones\' Wi-Fi access point is' },
    { kind: 'text', label: 'Port', w: '90px', val: String(pf.port), commit: 'blur', set: (v) => { if (v.trim() && Number(v) !== pf.port) void setWebRemotePort(Number(v)); },
      desc: `TCP, ${WEB_REMOTE_DEFAULT_PORT} unless another program has it — part of the address the phone opens (restarts the remote)` },
    { kind: 'seg', label: 'Phones may', opts: [{ v: 'view', name: 'VIEW ONLY' }, { v: 'control', name: 'CONTROL' }], val: pf.access, set: (v) => { void setWebRemoteAccess(v === 'control' ? 'control' : 'view'); },
      help: 'VIEW ONLY: paired phones read the show and press nothing. CONTROL: they also run PLAY, PAUSE, STOP, a jump to a section or cue, a song from the set list, BLACKOUT and PANIC — each a LOG line naming the phone. It changes at once for every paired phone.',
      desc: pf.access === 'control' ? 'paired phones press the big buttons — each press is a LOG line naming the phone' : 'paired phones read the show; their buttons are greyed out' },
    { kind: 'toggle', label: 'Allow routed phones', val: pf.allowRouted, set: () => { void setWebRemoteRouted(!pf.allowRouted); },
      desc: 'accept a phone that is not on the chosen network\'s own subnet (one reached through a router or a VPN) — off, the page refuses it' },
    status,
    ...(st.running && st.urls.length ? [{ kind: 'code', label: 'Open on the phone', desc: 'type it in the phone\'s browser (or COPY and send it) — the one on the show network', text: st.urls.join('\n') } as SettingsRow] : []),
    stat('PIN', pinText, st.pinRetired ? WARN : st.running ? '#7dd8ff' : GREY),
    { kind: 'action', label: '👁 SHOW PIN', act: showWebRemotePin, disabled: st.running ? undefined : 'Switch the WEB REMOTE on first — the PIN is made when it starts.',
      help: 'Show the 6-digit pairing PIN for 30 seconds, to type it on the phone. Keep it off screen shares and front-of-house monitors: anyone on the show network with the PIN can pair.' },
    { kind: 'action', label: '↻ NEW PIN', act: () => { void newWebRemotePin(); }, disabled: st.running ? undefined : 'Switch the WEB REMOTE on first — the PIN is made when it starts.',
      help: 'Make a new pairing PIN: the old one stops pairing phones; phones already paired keep working. Five wrong PINs from one phone lock it out for a minute, and twenty wrong PINs retire the PIN until you make a new one.' },
    stat('Phones', st.phones.length ? st.phones.slice(0, 8).map((p) => `${p.name || 'phone'} · ${p.address} · ${ago(p.agoMs)}`).join('\n') : 'none paired since the remote started', live ? OK : GREY),
    { kind: 'action', label: forgetArmed ? '✕ FORGET PHONES — CLICK AGAIN TO CONFIRM' : '✕ FORGET PHONES', act: () => { void forgetWebRemotePhones(); },
      help: 'Unpair every phone: each one must type a PIN again (a new PIN is made). Do it after the show, or when a phone was lost or lent. Click twice — the second click within 4 s confirms.' },
    note('Windows: an install for all users already lets StruKture through the firewall; otherwise allow StruKture when Windows asks (tick Public too when the show network shows as Public). The page is plain HTTP like OSC and Art-Net: anyone on the show network can read what a paired phone reads. Keep the show network to the show, use VIEW ONLY unless a phone needs the buttons, and FORGET PHONES after the show.'),

    head('PHONE ALERTS — a push to your phone when the show needs you'),
    note('Through ntfy (ntfy.sh, or your own ntfy server): install the ntfy app on the phone, subscribe to the topic below, switch alerts on. Off until you switch it on. The texts are fixed — “BACKUP changed hands”, “incoming timecode was lost” — and never carry a song, cue, project or computer name. The same alert at most once a minute, 30 an hour; each one sent is a LOG line.'),
    { kind: 'toggle', label: 'Phone alerts', val: al.on, set: () => { setAlerts({ on: !al.on }, !al.on ? 'PHONE ALERTS on' : 'PHONE ALERTS off'); },
      desc: !native ? 'runs in the desktop app' : al.on ? (TOPIC_RE.test(al.topic) ? `on — to ${al.server}/${al.topic}` : 'on — but no topic yet: MAKE TOPIC') : 'off — nothing is sent' },
    { kind: 'text', label: 'Alert server', w: '220px', val: al.server, commit: 'blur', set: (v) => { setServer(v); },
      desc: `${NTFY_DEFAULT_SERVER} unless you run your own ntfy server — https:// keeps the alert private on the way` },
    { kind: 'text', label: 'Topic', w: '220px', val: al.topic, commit: 'blur', set: (v) => { setTopic(v); },
      desc: 'the channel the phone subscribes to — anyone who knows it reads your alerts, so keep it long and random (letters, digits, - and _)' },
    { kind: 'action', label: '⚄ MAKE TOPIC', act: () => { setAlerts({ topic: newAlertTopic() }, 'PHONE ALERTS — a new random topic; subscribe to it in the ntfy app'); },
      help: 'Make a long random topic nobody will guess (strukture- and 12 letters and digits). Subscribe to the new one in the ntfy app — the old topic gets nothing more.' },
    ...(TOPIC_RE.test(al.topic) ? [{ kind: 'code', label: 'Subscribe on the phone', desc: 'in the ntfy app: + › the topic (and the server, when it is not ntfy.sh) — or open this address on the phone', text: `${al.server}/${al.topic}` } as SettingsRow] : []),
    { kind: 'text', label: 'Access token', w: '220px', val: '', commit: 'blur', set: (v) => { setToken(v); },
      desc: al.token ? `set (…${al.token.slice(-4)}) — type a new one to replace it, or a single - to clear it` : 'only for a private ntfy server that asks for one (tk_…); empty for ntfy.sh' },
    { kind: 'toggle', label: 'SHOW CHECK turns NOT READY', val: al.showCheck, set: () => { setAlerts({ showCheck: !al.showCheck }); },
      desc: 'when the verdict goes from OK or NEEDS ATTENTION to NOT READY (not the first check after opening a show)' },
    { kind: 'toggle', label: 'BACKUP changes hands', val: al.backup, set: () => { setAlerts({ backup: !al.backup }); },
      desc: 'when this computer goes LIVE or STANDBY after being the other, or the other computer goes quiet' },
    { kind: 'toggle', label: 'Timecode input lost', val: al.tcIn, set: () => { setAlerts({ tcIn: !al.tcIn }); },
      desc: 'when a locked timecode input loses lock while the show plays — an MTC or Art-Net source stopped mid-song alerts too (off by default)' },
    { kind: 'toggle', label: 'Timecode out of sync', val: al.tcOut, set: () => { setAlerts({ tcOut: !al.tcOut }); },
      desc: 'when an LTC, MTC or Art-Net output\'s IN SYNC dot turns red' },
    { kind: 'action', label: '🔔 SEND TEST', act: () => { void sendPhoneAlert('test'); }, disabled: TOPIC_RE.test(al.topic) ? undefined : 'Type a topic or MAKE TOPIC first.',
      help: 'Send one test alert now, whether alerts are on or not, to check the server, the topic and the phone. The LOG says whether the server took it.' },
  ];
  return rows;
}

function setAlerts(patch: Partial<PhoneAlertPrefs>, line?: string): void {
  setPhoneAlertPrefs(patch);
  if (line) log('info', 'remote', line);
}

function setServer(v: string): void {
  const s = v.trim().replace(/\/+$/, '');
  if (!s) { setAlerts({ server: NTFY_DEFAULT_SERVER }); return; }
  if (!/^https?:\/\/[^\s/]+/i.test(s)) { log('warn', 'remote', `Settings › WEB REMOTE — alert server not taken: it starts with https:// (or http://)`); return; }
  setAlerts({ server: s }, `PHONE ALERTS — server ${s}`);
}

function setTopic(v: string): void {
  const t = v.trim();
  if (t === usePrefs.getState().phoneAlerts.topic) return;
  if (!TOPIC_RE.test(t)) { log('warn', 'remote', 'Settings › WEB REMOTE — topic not taken: letters, digits, - and _ only, at most 64'); return; }
  if (t.length < 12) log('warn', 'remote', 'PHONE ALERTS — a short topic is easy to guess; anyone who guesses it reads your alerts (MAKE TOPIC makes a long one)');
  setAlerts({ topic: t }, 'PHONE ALERTS — a new topic; subscribe to it in the ntfy app');
}

function setToken(v: string): void {
  const t = v.trim();
  if (!t) return;
  if (t === '-') { setAlerts({ token: '' }, 'PHONE ALERTS — access token cleared'); return; }
  if (!/^[A-Za-z0-9_.-]{1,200}$/.test(t)) { log('warn', 'remote', 'Settings › WEB REMOTE — access token not taken: it has characters a token never has'); return; }
  setAlerts({ token: t }, 'PHONE ALERTS — access token set');
}
