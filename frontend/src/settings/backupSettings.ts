/**
 * Settings › BACKUP [0.43.0] (§3.1): the switch, this computer's designation, its role and the other computer, TAKE OVER
 * / RECLAIM, the readiness list, the pairing (the token masked, COPY copies it whole), the network and port, what
 * listens, THIS COMPUTER (STANDBY AUDIO, window speed, outputs held, the copy) and the rig notes. These settings belong
 * to this computer, not the project: they live in backup.json beside unreal-bridge.json, written by the native host —
 * every change goes to it (backupConfigure, the tokens) and the rows read its status back through the store.
 *
 * The model never reaches any of it (§4.1): no MCP tool switches BACKUP, picks its network, reads the token or presses
 * TAKE OVER. The LOG never prints the token.
 */
import { create } from 'zustand';
import { isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { useAppInfo } from '@/engine/appInfo';
import { backupConfigure, backupInterfaces, backupNewToken, backupSetToken, pageSendingNow } from '@/engine/backupNative';
import { onInbox } from '@/engine/backupHooks';
import { backupBytes, backupEta, backupHost, groupDigits, setBackupConfirm, useBackup, type BackupView, type ReadinessKey } from '@/engine/backupStore';
import {
  BACKUP_DEFAULT_TCP_PORT, BACKUP_TOKEN_SHOW_MS, BACKUP_UDP_OFFSET, backupPortProblem, backupTokenFrom, maskUnrealToken,
  type BackupConfigurePatch, type BackupInterface, type BackupStatusAnswer,
} from '@/engine/backupProtocol';
import { publicBlocking } from '@/engine/showChecks/derive';
import { clickTakeOver, confirmClick, confirmOpen, FG, noteTakeOverEvent, otherLine, readinessFg, roleLine, takeOverPlan } from '@/shell/BackupChip';
import type { SettingsRow } from './settings';

/** The guide's BACKUP STRUKTURE chapter (docs/USER_GUIDE.md) */
export const BACKUP_GUIDE_ANCHOR = 'backup-strukture--a-second-computer-takes-over-0430';

// ---------- what only this tab keeps: the adapters, the token shown ----------

interface BackupSettingsUi { interfaces: BackupInterface[]; tokenShownUntil: number; rev: number }
export const useBackupSettingsUi = create<BackupSettingsUi>(() => ({ interfaces: [], tokenShownUntil: 0, rev: 0 }));
const setUi = (patch: Partial<BackupSettingsUi>) => useBackupSettingsUi.setState((s) => ({ ...patch, rev: s.rev + 1 }));

/** This computer's adapters again (opening the tab, ↻ REFRESH NETWORKS). */
export async function refreshBackupInterfaces(): Promise<BackupInterface[]> {
  const list = await backupInterfaces();
  setUi({ interfaces: list });
  return list;
}

/** 👁 SHOW TOKEN: the whole token for 10 s. */
export function showBackupToken(): void {
  setUi({ tokenShownUntil: Date.now() + BACKUP_TOKEN_SHOW_MS });
  log('info', 'backup', 'Settings › BACKUP — the pair token is shown for 10 s');
}

/** SettingsOverlay, while it is mounted: a handover that failed after its press, or is done, shows on the button. */
export function watchBackupOutcomes(): () => void {
  return onInbox('event', (m) => noteTakeOverEvent(m));
}

// ---------- the calls ----------

const said = (where: string, r: BackupStatusAnswer): boolean => {
  if (r && (r as { ok?: unknown }).ok === false) { log('warn', 'backup', `Settings › BACKUP — ${where}: ${(r as { error?: string }).error || 'refused'}`); return false; }
  return true;
};

/** A peer that is LIVE and heard while this computer stands by: BACKUP stays on here (the host refuses it too). */
function peerLiveHeard(v: BackupView): boolean {
  const p = v.status?.peer;
  return v.role !== 'live' && !!p && p.heard && p.role === 'live';
}

/** This computer's own button for making itself LIVE: RECLAIM on the MAIN, TAKE OVER on the BACKUP (BackupChip's word). */
const takeWord = (v: BackupView): string => (v.designation === 'MAIN' ? 'RECLAIM' : 'TAKE OVER');

/** The switch. Off on a STANDBY whose LIVE computer is heard is refused: TAKE OVER (RECLAIM) first, or switch BACKUP off there. */
export async function setBackupOn(on: boolean): Promise<void> {
  const v = useBackup.getState();
  if (!on && peerLiveHeard(v)) {
    log('warn', 'backup', `Settings › BACKUP — BACKUP stays on: ${backupHost(v, 'live')} is LIVE and this computer stands by for it. Press ${takeWord(v)} first, or switch BACKUP off on the LIVE computer.`);
    return;
  }
  // on: whether this page sends the show itself (music, Web MIDI, page LTC), which the host cannot see — it holds nothing then
  const r = await backupConfigure(on ? { enabled: true, pageSending: pageSendingNow() } : { enabled: false });
  if (r && (r as { code?: string }).code === 'peer-live') { log('warn', 'backup', `Settings › BACKUP — BACKUP stays on: ${backupHost(v, 'live')} is LIVE and this computer stands by for it. Press ${takeWord(v)} first, or switch BACKUP off on the LIVE computer.`); return; }
  said(on ? 'BACKUP was not switched on' : 'BACKUP was not switched off', r);
}

/** This computer is the MAIN or the BACKUP — fixed while paired. */
export async function setBackupDesignation(d: 'MAIN' | 'BACKUP'): Promise<void> {
  const v = useBackup.getState();
  if (v.designation === d) return;
  if (v.status?.session?.up) { log('warn', 'backup', `Settings › BACKUP — this computer stays ${v.designation} while it is paired: switch BACKUP off to change it`); return; }
  said(`this computer stays ${v.designation}`, await backupConfigure({ designation: d }));
}

/** Network, Main's address, routed computers, STANDBY AUDIO. */
export async function setBackupNet(patch: BackupConfigurePatch): Promise<void> {
  said('not changed', await backupConfigure(patch));
}

/** Port: the TCP port; the heartbeat takes the one 9 above it. A port another part of StruKture uses is refused. */
export async function setBackupPort(text: string): Promise<void> {
  const n = Number(String(text).trim());
  // the UNREAL BRIDGE's and the BLENDER BRIDGE's own ports when they are not their defaults (47930 and 47980 are in the table)
  const set = [['UNREAL', usePrefs.getState().unrealBridge?.port], ['BLENDER', usePrefs.getState().blenderBridge?.port]] as const;
  const taken = set.find(([, p]) => p && (p === n || p === n + BACKUP_UDP_OFFSET));
  const why = backupPortProblem(n) || (taken ? `${taken[1] === n ? '' : `the heartbeat would take ${taken[1]}, and `}the ${taken[0]} BRIDGE uses ${taken[1]}` : '');
  if (why) { log('warn', 'backup', `Settings › BACKUP — port ${String(text).trim()} not taken: ${why}`); return; }
  if (n === useBackup.getState().status?.tcpPort) return;
  said(`port ${n} not taken`, await backupConfigure({ tcpPort: n, udpPort: n + BACKUP_UDP_OFFSET }));
}

/**
 * The pair BACKUP is set to when it is on and not the default (47950 / 47959 are in the UNREAL table already): Settings ›
 * UNREAL BRIDGE refuses its port too. Null when there is none to keep clear.
 */
export function backupPairInUse(): readonly [number, number] | null {
  const st = useBackup.getState().status;
  if (!st?.enabled || (st.tcpPort === BACKUP_DEFAULT_TCP_PORT && st.udpPort === BACKUP_DEFAULT_TCP_PORT + BACKUP_UDP_OFFSET)) return null;
  return [st.tcpPort, st.udpPort];
}

/** SET TOKEN: never applied half typed (the field commits on Enter or leaving it); the LOG never prints it. */
export async function setBackupTokenText(text: string): Promise<void> {
  if (!text.trim()) return;
  if (!backupTokenFrom(text)) { log('warn', 'backup', 'Settings › BACKUP — that is not a pair token (20 letters and digits, like 7K3Q-9XWM-2PDA-H4TN-ZB8R)'); return; }
  if (said('the token was not set', await backupSetToken(text))) log('info', 'backup', 'Settings › BACKUP — pair token set: the two computers pair once both hold it');
}

/** True while this computer is LIVE and the BACKUP standing by is armed: a new token would let it go. */
function tokenLocked(v: BackupView): boolean {
  return v.role === 'live' && !!v.status?.peer?.armed;
}
const TOKEN_LOCKED = 'Not while the STANDBY is armed to take over — make the new token on the STANDBY instead (it lets this pair go), or switch BACKUP off here first';

/** ↻ NEW TOKEN: two clicks, the second 0.6 to 4 s after the first. */
export async function clickNewToken(nowMs = Date.now()): Promise<void> {
  const v = useBackup.getState();
  if (tokenLocked(v)) { log('warn', 'backup', `Settings › BACKUP — no new token: ${TOKEN_LOCKED.replace(/^Not /, 'not ')}`); return; }
  const { fire, next } = confirmClick(v.confirm, 'newtoken', nowMs);
  setBackupConfirm(next);
  if (!fire) return;
  const r = await backupNewToken();
  if (r && (r as { code?: string }).code === 'armed-live') { log('warn', 'backup', `Settings › BACKUP — no new token: ${TOKEN_LOCKED.replace(/^Not /, 'not ')}`); return; }
  if (said('no new token', r)) log('info', 'backup', 'Settings › BACKUP — a new pair token: COPY it and SET TOKEN on the other computer, which waits until it has it');
}

function openBackupShowCheck(): void {
  void import('@/engine/mcpView').then((m) => m.showInApp({ panel: 'showcheck' }));
  void import('@/engine/showCheck').then((m) => m.runShowCheck({ reason: 'panel' }));
}

function openBackupGuide(): void {
  useApp.getState().openSettings(false);
  void import('@/engine/mcpView').then((m) => m.showInApp({ guide: BACKUP_GUIDE_ANCHOR }));
}

// ---------- the rows' words ----------

const isMac = () => /mac/i.test((typeof navigator !== 'undefined' && navigator.platform) || '');
const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** The switch's line under its label, by state. */
export function backupSwitchDesc(v: BackupView, native = isNative()): string {
  if (!native || !v.native) return 'runs in the desktop app';
  if (!v.enabled) return 'off — this computer\'s outputs are its own; nothing listens';
  if (v.status && !v.status.designationSet) return 'on — listening 3 s for a MAIN on the network before this computer becomes MAIN or BACKUP; outputs as they were';
  if (v.role === 'live') return 'on — LIVE: this computer sends the show';
  if (v.role === 'standby') return 'on — STANDBY: outputs held silent, following the LIVE computer';
  if (v.role === 'ambiguous') return `on — NOT LIVE: nobody here is sure who is LIVE; outputs held until ${takeWord(v)}`;
  return 'on — finding the other computer; outputs held';
}

/**
 * The adapter names of addresses, as the Listening and Paths rows say them, a self-given (169.254) address marked
 * link-local [0.45.0]: that is all the address says — it was "(direct cable)", which a direct cable with the fixed range
 * the guide asks for never got, and a link-local show network on a switch always did.
 */
function adapterName(addr: string, nets: BackupInterface[]): string {
  const n = nets.find((x) => x.address === addr || x.name === addr);
  return n ? `${n.name || n.address}${n.linkLocal ? ' (link-local)' : ''}` : addr;
}

/** Settings › BACKUP › Listening. */
export function listeningLine(v: BackupView, nets: BackupInterface[]): { text: string; fg: string } {
  const st = v.status;
  if (!st || !v.enabled) return { text: '—', fg: FG.idle };
  // red only while the heartbeat does not come through (a Public network with StruKture allowed on it blocks nothing)
  const blocking = publicBlocking(st);
  if (blocking.length) return { text: `Windows files ${blocking.map((a) => adapterName(a, nets).replace(/ \(link-local\)$/, '')).join(', ')} as Public and the heartbeat does not come through — make it Private, or allow StruKture on public networks`, fg: FG.bad };
  if (!st.listening.length) return { text: `NOT LISTENING — ${st.listenError || 'starting…'}`, fg: st.listenError ? FG.bad : FG.idle };
  return { text: `TCP ${st.tcpPort} · UDP ${st.udpPort} on ${[...new Set(st.listening.filter((a) => a !== '127.0.0.1').map((a) => adapterName(a, nets)))].join(', ') || 'this computer only'}`, fg: FG.ok };
}

/** Settings › BACKUP › Paths: each path between the two, by adapter name only ("routed": through a router, no adapter of its own). */
export function pathsLine(v: BackupView, nets: BackupInterface[]): { text: string; fg: string } {
  const paths = v.status?.peer?.paths ?? [];
  if (!v.enabled || !paths.length) return { text: '—', fg: FG.idle };
  return { text: paths.map((p) => `${p.local ? adapterName(p.local, nets) : 'routed'} ${p.state === 'ok' ? 'OK' : 'QUIET'}`).join(' · '), fg: paths.every((p) => p.state === 'ok') ? FG.ok : FG.warn };
}

/** Settings › BACKUP › Outputs held. */
export function heldLine(v: BackupView): string {
  if (!v.enabled) return '—';
  if (v.role === 'live') return 'none — this computer is LIVE';
  const h = v.held;
  const since = v.status?.held?.sinceMs;
  return `${groupDigits(h.osc)} OSC · ${groupDigits(h.dmx)} DMX · ${groupDigits(h.timecode)} timecode · ${groupDigits(h.midi)} MIDI held${since ? ` since ${hhmm(since)}` : ''}`;
}

/** Settings › BACKUP › Copy: how far the copy of the show has come (on the LIVE computer: how far the BACKUP's has). */
export function copyLine(v: BackupView): { text: string; fg: string } {
  const st = v.status;
  if (!st || !v.enabled) return { text: '—', fg: FG.idle };
  const m = st.mirror;
  if (v.role === 'live') {
    const r = st.peer?.readiness;
    if (!r) return { text: m.rev ? `change ${groupDigits(m.rev)} — no BACKUP has reported` : 'nothing copied yet', fg: FG.idle };
    const lag = m.rev - r.appliedRev;
    return lag > 0 ? { text: `change ${groupDigits(r.appliedRev)} of ${groupDigits(m.rev)} on the BACKUP — ${lag} behind`, fg: FG.warn } : { text: `change ${groupDigits(m.rev)} on both · in step`, fg: FG.ok };
  }
  if (v.ownReadiness?.waitingFull) return { text: 'waiting to copy the new show until this computer stops', fg: FG.warn };
  if (!m.showId) return { text: 'nothing copied yet', fg: FG.idle };
  const lag = m.rev - m.appliedRev;
  return lag > 0 ? { text: `change ${groupDigits(m.appliedRev)} of ${groupDigits(m.rev)} — ${lag} behind`, fg: FG.warn } : { text: `change ${groupDigits(m.appliedRev)} of ${groupDigits(m.rev)} · in step`, fg: FG.ok };
}

/** Settings › BACKUP › Songs. */
export function songsLine(v: BackupView): { text: string; fg: string } {
  const r = v.role === 'live' ? v.status?.peer?.readiness ?? null : v.ownReadiness;
  if (!v.enabled || !r) return { text: '—', fg: FG.idle };
  if (r.songsReady >= r.songs && r.files.left === 0) return { text: `${r.songs} of ${r.songs} ready`, fg: FG.ok };
  const left = Math.max(1, r.songs - r.songsReady);
  const eta = backupEta(r.files.bytesLeft, v.status?.files?.rateBps ?? 0);
  return { text: `${r.songsReady} of ${r.songs} — ${left} copying (${backupBytes(r.files.bytesLeft)}${eta ? `, ${eta}` : ''})`, fg: FG.warn };
}

const READY_LABEL: Record<ReadinessKey, string> = {
  paired: 'Paired', versions: 'Versions', show: 'Show', songs: 'Song audio', analysis: 'Analysis', stems: 'Stems', transport: 'Transport',
  outputs: 'Outputs', devices: 'Devices', decks: 'Decks', arena: 'Arena', armed: 'Armed', page: 'This window', backup: 'The BACKUP',
};

// ---------- the rows (§3.1, in this order) ----------

export function backupRows(head: (l: string) => SettingsRow, note: (l: string) => SettingsRow, stat: (l: string, v: string, fg?: string) => SettingsRow): SettingsRow[] {
  const v = useBackup.getState();
  const ui = useBackupSettingsUi.getState();
  const st = v.status;
  const native = isNative() && v.native;
  const now = Date.now();
  const nets = ui.interfaces;
  const host = backupHost(v);
  const paired = !!st?.session?.up && !!st.peer?.paired;
  const isBackup = v.designation === 'BACKUP';
  const live = v.enabled && v.role === 'live';
  const ownVersion = useAppInfo.getState().version;
  const s = (label: string, line: { text: string; fg: string }, help?: string): SettingsRow => ({ ...stat(label, line.text, line.fg), ...(help ? { help } : {}) } as SettingsRow);

  // row 7: TAKE OVER / RECLAIM on a STANDBY (the chip's popover shows the same plan), a note on the LIVE computer
  const plan = takeOverPlan(v, now, ownVersion);
  const takeOver: SettingsRow = plan.show === 'live-note' ? note(plan.label)
    : { kind: 'action', label: plan.label, helpTitle: plan.word, help: plan.help, act: () => clickTakeOver(ownVersion), keys: true,
      ...(plan.disabled ? { disabled: plan.disabled } : plan.busy ? { disabled: 'The host is answering — a moment.' } : {}), ...(plan.line ? { line: plan.line } : {}) };

  // the readiness (§3.6): what this STANDBY lacks before it takes over cleanly — or, on the LIVE computer, what the BACKUP reports
  const ready: SettingsRow[] = v.enabled && v.readiness.length
    ? v.readiness.map((r) => ({ ...stat(READY_LABEL[r.key], r.text, readinessFg(r)), help: r.help } as SettingsRow))
    : [stat('Readiness', v.enabled ? 'waiting for the host\'s first word' : 'switch BACKUP on, here and on the other computer')];

  // the network: ALL WIRED NETWORKS first, then each adapter, EVERY ADAPTER, and a saved one that is not up
  const iface = st?.iface || 'wired';
  const adapterOpts = nets.map((n) => ({ v: n.address, name: `${n.name || 'Adapter'} — ${n.address}${n.linkLocal ? ' (link-local)' : n.kind === 'wifi' ? ' (Wi-Fi)' : n.kind === 'virtual' ? ' (virtual)' : ''}` }));
  const known = iface === 'wired' || iface === 'all' || nets.some((n) => n.address === iface);
  const netOpts = [{ v: 'wired', name: 'ALL WIRED NETWORKS (suggested)' }, ...adapterOpts, { v: 'all', name: 'EVERY ADAPTER' }, ...(known ? [] : [{ v: iface, name: `${iface} (not up)` }])];

  const token = st?.token ?? '';
  const shown = now < ui.tokenShownUntil;
  const newTokenOpen = confirmOpen(v.confirm, 'newtoken', now);
  const port = st?.tcpPort ?? BACKUP_DEFAULT_TCP_PORT;
  const speed = st?.windowSpeed === 'full' ? 'full while hidden' : st?.windowSpeed === 'restart' ? 'restart StruKture once on this computer so a hidden window keeps full speed' : '—';

  return [
    head('BACKUP — a second computer takes over the show'),
    note('Two computers run the same show. The LIVE one sends every output; the STANDBY one copies the show and follows the transport with every output held silent, and takes over when the LIVE one goes quiet for about 3 s. It never hands the show back by itself: RECLAIM does. Only the LIVE computer talks to the CDJs. These settings belong to this computer, not the project.'),
    { kind: 'toggle', label: 'Backup', val: v.enabled, desc: backupSwitchDesc(v, isNative()), set: () => { void setBackupOn(!v.enabled); },
      help: 'Pairs this computer with a second StruKture. While on, this computer sends its outputs only while it is LIVE. Switching it off on a STANDBY while the other computer is LIVE is refused — press TAKE OVER (RECLAIM on the MAIN) first, or switch BACKUP off on the LIVE one.' },
    { kind: 'seg', label: 'This computer', opts: [{ v: 'MAIN', name: 'MAIN' }, { v: 'BACKUP', name: 'BACKUP' }], val: v.designation, set: (d) => { void setBackupDesignation(d as 'MAIN' | 'BACKUP'); },
      ...(paired ? { badge: 'switch BACKUP off to change it', disabled: `Paired with ${host} — switch BACKUP off to change it` } : {}),
      ...(v.enabled && st && !st.designationSet ? { desc: 'listening for a MAIN for 3 s — BACKUP when one is heard, else MAIN' } : {}),
      help: 'MAIN runs the show when both are up; BACKUP stands by. Fixed per computer: after a takeover the MAIN stays MAIN and comes back as STANDBY until you RECLAIM. Pair one of each — two MAINs or two BACKUPs are refused.' },
    s('Role', roleLine(v)),
    s('Other computer', otherLine(v)),
    takeOver,
    head(live ? 'THE BACKUP' : 'READY TO TAKE OVER'),
    ...ready,
    head('PAIRING'),
    { kind: 'code', label: 'Pair token', text: token ? (shown ? token : maskUnrealToken(token)) : '(made when BACKUP is first switched on)', copyText: token || undefined,
      desc: 'The secret both computers share. Make it on one with ↻ NEW TOKEN, then COPY it and SET TOKEN on the other. It never travels: each computer proves it holds it. COPY copies it whole.' },
    { kind: 'action', label: '👁 SHOW TOKEN', helpTitle: 'SHOW TOKEN', act: showBackupToken,
      help: 'Shows the whole pair token for 10 seconds, to type it on the other computer. Keep it off screen shares and front-of-house monitors.' },
    { kind: 'action', label: newTokenOpen ? '↻ NEW TOKEN — CLICK AGAIN TO CONFIRM' : '↻ NEW TOKEN', helpTitle: 'NEW TOKEN', act: () => { void clickNewToken(); },
      ...(tokenLocked(v) ? { disabled: TOKEN_LOCKED } : {}),
      help: 'Makes a new pair token and lets the other computer go until it has the new one (SET TOKEN there). Click twice — the second click 0.6 to 4 s after the first confirms.' },
    { kind: 'text', label: 'Set token', w: '260px', val: '', commit: 'blur', set: (t) => { void setBackupTokenText(t); },
      help: 'Paste the token COPY gave you on the other computer. Dashes and spaces do not matter; a token is never applied half typed.' },
    { kind: 'select', label: 'Network', opts: netOpts, val: iface, set: (a) => { void setBackupNet({ iface: a, ifaceName: nets.find((n) => n.address === a)?.name ?? '' }); },
      help: 'Where the two computers hear each other. ALL WIRED NETWORKS uses the show network and a direct cable between the two if you add one; a takeover needs every path to go quiet. Wi-Fi and VPNs are left out unless picked, so a computer that left the show network is not kept alive by them.' },
    ...(isBackup ? [{ kind: 'text', label: 'Main\'s address', w: '160px', val: st?.peerAddress ?? '', commit: 'blur', set: (a: string) => { void setBackupNet({ peerAddress: a.trim() }); },
      help: 'Only when the MAIN is not found by itself (its beacon does not reach this computer): its address on the show network, with :port when it is not 47950.' } as SettingsRow] : []),
    { kind: 'toggle', label: 'Allow routed computers', val: !!st?.allowRouted, set: () => { void setBackupNet({ allowRouted: !st?.allowRouted }); },
      help: 'Off: the other computer must be on this network\'s own subnet. On: also through a router — only on a show network you trust.' },
    { kind: 'text', label: 'Port', w: '90px', val: String(port), commit: 'blur', set: (t) => { void setBackupPort(t); },
      desc: `TCP ${port} · the heartbeat takes UDP ${port + BACKUP_UDP_OFFSET}`,
      help: 'TCP port the MAIN listens on; the heartbeat uses UDP on the port 9 above it. Type the same on both computers. Refused: the ports the MCP server, NETWORK VIEWER, NOTCH BRIDGE, UNREAL BRIDGE, BLENDER BRIDGE, Unreal Engine (its MCP server, Remote Control and nDisplay), Art-Net, DECK SYNC, StageLinQ and AudioSlice use.' },
    s('Listening', listeningLine(v, nets)),
    s('Paths', pathsLine(v, nets)),
    head('THIS COMPUTER'),
    { kind: 'seg', label: 'Standby audio', opts: [{ v: 'silent', name: 'SILENT' }, { v: 'live', name: 'LIVE' }], val: st?.standbyAudio ?? 'silent', set: (a) => { void setBackupNet({ standbyAudio: a === 'live' ? 'live' : 'silent' }); },
      help: 'SILENT (default): this computer\'s music and LTC stay silent while it stands by, and its window is muted; at a takeover they come up in 10 ms — when StruKture carries the show\'s music that leaves about 3 s of silence. LIVE: the STANDBY\'s music and LTC play too, for a hardware A/B switch that picks one computer.' },
    stat('Window speed', speed, st?.windowSpeed === 'restart' ? FG.warn : FG.idle),
    stat('Outputs held', heldLine(v)),
    s('Copy', copyLine(v)),
    s('Songs', songsLine(v)),
    note('Windows asks to allow StruKture the first time BACKUP listens — allow it on private and public networks, on both computers, or make the show networks Private. On a network Windows calls Public, a firewall that does not allow StruKture there blocks the heartbeat silently; SHOW CHECK and Listening name it while the heartbeat does not come through it but does through another path, and when nothing of the other computer comes through at all SHOW CHECK says the two are not paired.'),
    note('Music, LTC on a sound card and MIDI over USB leave each computer on its own and cannot be silenced by software on a computer that lost only its network — run them through a hardware A/B switch, or from one computer only.'),
    note('An Art-Net node that merges HTP keeps a stopped computer\'s last frame for about 10 s — set the nodes to LTP or to one source for a backup rig.'),
    note('Not copied and not taken over: the NOTCH BRIDGE, a paired Unreal, a Blender (it follows the StruKture it is connected to), the SHOTZ BRIDGE (switch it on on both computers with the same token), the SHOTZ plugin (Settings › PLUGINS › SHOTZ — switch it on in both computers with the same settings), MCP clients, NETWORK VIEWER bookmarks, and programs that send OSC to this computer\'s address (AudioSlice, LightAct\'s OSC IN). Send those to both computers or to a broadcast address.'),
    { kind: 'action', label: '→ SHOW CHECK › BACKUP', act: openBackupShowCheck,
      help: 'Opens SHOW CHECK at its BACKUP area: whether this pair would take over cleanly now.' },
    { kind: 'action', label: '→ USER GUIDE › BACKUP', act: openBackupGuide,
      help: 'Opens the user guide at BACKUP STRUKTURE: setup, what fails over, the rig tests.' },
    ...(native ? [{ kind: 'action', label: '↻ REFRESH NETWORKS', helpTitle: 'REFRESH NETWORKS', act: () => { void refreshBackupInterfaces(); },
      help: 'Lists the network adapters again (after plugging a cable or a DHCP change).' } as SettingsRow] : []),
    ...(isMac() ? [note('macOS: the Mac version of BACKUP is on hold — the Windows one is the tested one for now.')] : []),
  ];
}
