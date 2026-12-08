/**
 * Settings › BACKUP [0.43.0] (§3.1, §3.4) — its rows in order; every control says what it does (the hover audit), in the
 * browser and in the desktop app; ↻ NEW TOKEN's two clicks (the second 0.6 to 4 s after the first: a double-click is one
 * click, one at 4.1 s starts over) and its lock while this computer is LIVE with the BACKUP armed; TAKE OVER / RECLAIM —
 * its states, the reasons it is disabled, the ANYWAY labels, the press and what the host answered; BACKUP off refused on
 * a STANDBY whose LIVE computer is heard; the token masked (COPY copies it whole, the LOG never prints it); SET TOKEN on
 * blur; the port refusals both ways with the UNREAL BRIDGE; the status lines.
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settingsRows, useSettings, type SettingsRow } from './settings';
import { SettingsOverlay } from './SettingsOverlay';
import {
  backupSwitchDesc, clickNewToken, copyLine, heldLine, listeningLine, pathsLine, setBackupOn, setBackupPort, setBackupTokenText, showBackupToken,
  songsLine, useBackupSettingsUi,
} from './backupSettings';
import { clickTakeOver, confirmClick, noteTakeOverEvent, otherLine, resetTakeOverForTest, roleLine, takeOverOutcome, takeOverPlan, CONFIRM_MAX_MS, CONFIRM_MIN_MS } from '@/shell/BackupChip';
import { applyBackupStatus, patchBackup, resetBackupStoreForTest, setBackupConfirm, useBackup } from '@/engine/backupStore';
import { BACKUP_CONFIRM_MAX_MS, BACKUP_CONFIRM_MIN_MS, type BackupInterface, type BackupStatus, type StandbyReadiness } from '@/engine/backupProtocol';
import { fakePeer, fakeStatus } from '@/test/backupTestKit';
import { usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { clearLog, logEntries } from '@/log/log';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { useTransport } from '@/engine/clock';
import { heldMidiPort, resetBackupGateForTest } from '@/engine/backupGate';
import { pageSendingNow } from '@/engine/backupNative';
import { fakeMidiPort } from '@/test/gateTestKit';

const native = vi.hoisted(() => ({ calls: [] as [string, unknown][], refuse: null as null | { ok: false; code: string; error: string }, takeOver: null as unknown, nets: [] as unknown[], problems: [] as string[] }));
vi.mock('@/engine/backupNative', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/engine/backupNative')>()),
  backupConfigure: async (patch: object) => {
    native.calls.push(['backupConfigure', patch]);
    if (native.refuse) return native.refuse;
    const store = await import('@/engine/backupStore');
    const st = store.useBackup.getState().status;
    if (st) store.applyBackupStatus({ ...st, ...patch } as BackupStatus);
    return { ...st, ...patch };
  },
  backupNewToken: async () => { native.calls.push(['backupNewToken', null]); return native.refuse ?? { ...useBackup.getState().status }; },
  backupSetToken: async (text: string) => { native.calls.push(['backupSetToken', text]); return native.refuse ?? { ...useBackup.getState().status }; },
  backupTakeOver: async (force: boolean, problem = '') => { native.calls.push(['backupTakeOver', force]); native.problems.push(problem); return native.takeOver ?? { ok: true, phase: 'handover', atMono: 1 }; },
  backupInterfaces: async () => native.nets,
  setBackupSettingsOpen: () => undefined,
  perfAt: () => performance.now() + 300,
}));

const TOKEN = 'TEST-2345-6789-ABCD-EFGH';
const NETS: BackupInterface[] = [
  { name: 'Ethernet 2', address: '192.168.1.21', prefix: 24, broadcast: '192.168.1.255', kind: 'ethernet', gateway: '', linkLocal: false, suggested: true, category: 'private' },
  { name: 'Ethernet 3', address: '169.254.10.2', prefix: 16, broadcast: '169.254.255.255', kind: 'ethernet', gateway: '', linkLocal: true, suggested: false, category: 'public' },
  { name: 'Wi-Fi', address: '10.0.0.3', prefix: 24, broadcast: '10.0.0.255', kind: 'wifi', gateway: '10.0.0.1', linkLocal: false, suggested: false, category: 'private' },
];

const rows = () => settingsRows('backup', useSettings.getState());
const row = <K extends SettingsRow['kind']>(label: string | RegExp, kind?: K) =>
  rows().find((r) => 'label' in r && (typeof label === 'string' ? r.label === label : label.test(r.label)) && (!kind || r.kind === kind)) as Extract<SettingsRow, { kind: K }>;
const lines = () => logEntries().map((e) => `${e.level}: ${e.msg}`);
const view = () => useBackup.getState();
const called = (name: string) => native.calls.filter((c) => c[0] === name);

/** A readiness the STANDBY reports: every song here, its transport in step. */
function readiness(o: Partial<StandbyReadiness> = {}): StandbyReadiness {
  return { showId: 'show-1', appliedRev: 482, complete: true, locked: true, transportErrMs: 4, songs: 18, songsReady: 18, current: { songId: 's1', ready: true, why: '' },
    missing: [], analysisDiffers: [], stemsDiffer: [], files: { left: 0, bytesLeft: 0 }, devices: { audioOut: true, ltcOut: null, midiOut: null }, deckSync: 'off',
    waitingFull: false, pageHz: 60, ...o };
}

/** This computer as the host says it is: a STANDBY BACKUP in step and armed, the MAIN LIVE (each case changes some of it). */
function host(o: Partial<BackupStatus> = {}, peer: Partial<NonNullable<BackupStatus['peer']>> = {}) {
  act(() => {
    resetBackupStoreForTest();
    applyBackupStatus(fakeStatus({
      enabled: true, role: 'standby', designation: 'BACKUP', epoch: 7, term: 3, watch: 'ok', armed: true, armedSinceMs: Date.now() - 60000, armWhyNot: '', inSync: true, inSyncForMs: 42000,
      compat: 'same', token: TOKEN, listening: ['192.168.1.21', '169.254.10.2'],
      peer: fakePeer({ designation: 'MAIN', host: 'MAIN-PC', role: 'live', playing: false, armed: false, inSync: false,
        paths: [{ local: '192.168.1.21', adapter: 'Ethernet 2', peer: '192.168.1.20', state: 'ok', ageMs: 30 }, { local: '169.254.10.2', adapter: 'Ethernet 3', peer: '169.254.10.1', state: 'ok', ageMs: 30 }], ...peer }),
      session: { up: true, sinceMs: 1, rttMs: 1, offsetMs: 0 },
      mirror: { showId: 'show-1', rev: 482, appliedRev: 482, lagParts: 0, lastPartAgoMs: 100 },
      ...o,
    }));
    patchBackup({ ownReadiness: readiness(), follower: { locked: true, errMs: 4 }, local: { ...view().local, pageHz: 60 } });
  });
}

beforeEach(() => {
  native.calls = []; native.refuse = null; native.takeOver = null; native.nets = []; native.problems = [];
  resetBackupStoreForTest();
  resetTakeOverForTest();
  useBackupSettingsUi.setState({ interfaces: [], tokenShownUntil: 0, rev: 0 });
  window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: () => 1 } } as never;
  clearLog();
});
afterEach(() => { delete window.__JUCE__; vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('Settings › BACKUP rows', () => {
  it('in order, the readiness between its head and PAIRING; the tab is listed with its title', () => {
    host();
    const kinds = rows().map((r) => ('label' in r ? `${r.kind}:${r.label}` : r.kind));
    const ready = kinds.indexOf('head:READY TO TAKE OVER');
    const pairing = kinds.indexOf('head:PAIRING');
    expect(kinds.slice(ready + 1, pairing).every((k) => k.startsWith('status:'))).toBe(true);
    expect(pairing - ready - 1).toBe(view().readiness.length);
    expect([...kinds.slice(0, ready + 1), ...kinds.slice(pairing)].filter((k) => !k.startsWith('note:'))).toEqual([
      'head:BACKUP — a second computer takes over the show',
      'toggle:Backup', 'seg:This computer', 'status:Role', 'status:Other computer', 'action:TAKE OVER',
      'head:READY TO TAKE OVER',
      'head:PAIRING', 'code:Pair token', 'action:👁 SHOW TOKEN', 'action:↻ NEW TOKEN', 'text:Set token', 'select:Network', "text:Main's address",
      'toggle:Allow routed computers', 'text:Port', 'status:Listening', 'status:Paths',
      'head:THIS COMPUTER', 'seg:Standby audio', 'status:Window speed', 'status:Outputs held', 'status:Copy', 'status:Songs',
      'action:→ SHOW CHECK › BACKUP', 'action:→ USER GUIDE › BACKUP', 'action:↻ REFRESH NETWORKS',
    ]);
    expect(rows().filter((r) => r.kind === 'note')).toHaveLength(5);
    // [21] round 2: SHOW CHECK warns of a Public network only while the heartbeat does not come through it; [S4] and only
    // while it comes through another path - heard on none, SHOW CHECK says not paired
    const firewall = rows().find((r) => r.kind === 'note' && 'label' in r && r.label.startsWith('Windows asks to allow StruKture'));
    const firewallText = firewall && 'label' in firewall ? firewall.label : '';
    expect(firewallText).toContain('allow it on private and public networks, on both computers, or make the show networks Private.');
    expect(firewallText).toContain('SHOW CHECK and Listening name it while the heartbeat does not come through it but does through another path, and when nothing of the other computer comes through at all SHOW CHECK says the two are not paired.');
    // the MAIN has no Main's address; on the LIVE computer row 7 is a note and the head says THE BACKUP
    host({ role: 'live', designation: 'MAIN' }, { designation: 'BACKUP', role: 'standby', armed: true });
    const live = rows().map((r) => ('label' in r ? `${r.kind}:${r.label}` : r.kind));
    expect(live).not.toContain("text:Main's address");
    expect(live).toContain('note:LIVE — TAKE OVER on the other computer hands the show over');
    expect(live).toContain('head:THE BACKUP');
    expect(live).not.toContain('action:RECLAIM');
  });

  it('every control says what it does — in the browser, and on a STANDBY in the desktop app', async () => {
    const el = document.createElement('div');
    document.body.append(el);
    const root: Root = createRoot(el);
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    delete window.__JUCE__;
    useApp.setState({ settingsOpen: true, stTab: 'backup' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    expect(el.textContent).toContain('BACKUP — a second computer takes over the show');
    expect(el.querySelector('.st-hd .c')!.textContent).toBe('These settings belong to this computer, not the project');
    expect(row('Backup', 'toggle').desc).toBe('runs in the desktop app');
    expect(auditHoverHelp(el).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: () => 1 } } as never;
    native.nets = NETS;
    host();
    await act(async () => { useBackupSettingsUi.setState({ interfaces: NETS, rev: 1 }); root.render(createElement(SettingsOverlay)); });
    expect(el.textContent).toContain('STANDBY · ARMED');
    expect(el.textContent).toContain('••••-••••-••••-••••-EFGH');
    expect(el.textContent).not.toContain('TEST-2345');
    expect(auditHoverHelp(el).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    await act(async () => { root.unmount(); });
    el.remove();
    useApp.getState().openSettings(false);
  });

  it('the switch says where this computer stands — and says it listens 3 s on its first switch-on (X19)', () => {
    expect(backupSwitchDesc(view(), true)).toBe('runs in the desktop app');
    host({ enabled: false, role: 'off' });
    expect(row('Backup', 'toggle')).toMatchObject({ val: false, desc: "off — this computer's outputs are its own; nothing listens" });
    host();
    expect(row('Backup', 'toggle').desc).toBe('on — STANDBY: outputs held silent, following the LIVE computer');
    host({ role: 'live' });
    expect(row('Backup', 'toggle').desc).toBe('on — LIVE: this computer sends the show');
    host({ role: 'boot', designationSet: false }, { heard: false, paired: false });
    expect(row('Backup', 'toggle').desc).toBe('on — listening 3 s for a MAIN on the network before this computer becomes MAIN or BACKUP; outputs as they were');
    expect(row('This computer', 'seg').desc).toBe('listening for a MAIN for 3 s — BACKUP when one is heard, else MAIN');
    // [55] NOT LIVE names this computer's own button: RECLAIM on the MAIN, TAKE OVER on the BACKUP
    host({ role: 'ambiguous', designation: 'MAIN' });
    expect(row('Backup', 'toggle').desc).toBe('on — NOT LIVE: nobody here is sure who is LIVE; outputs held until RECLAIM');
    host({ role: 'ambiguous' });
    expect(row('Backup', 'toggle').desc).toBe('on — NOT LIVE: nobody here is sure who is LIVE; outputs held until TAKE OVER');
  });

  it('the designation is locked while paired; changing it otherwise goes to the host', async () => {
    host();
    expect(row('This computer', 'seg')).toMatchObject({ badge: 'switch BACKUP off to change it', disabled: 'Paired with MAIN-PC — switch BACKUP off to change it' });
    host({ session: { up: false, sinceMs: null, rttMs: null, offsetMs: null } }, { heard: false, paired: false });
    row('This computer', 'seg').set('MAIN');
    await vi.waitFor(() => expect(called('backupConfigure')).toEqual([['backupConfigure', { designation: 'MAIN' }]]));
  });
});

describe('the role and the other computer', () => {
  it('say what the host says (§3.1 rows 5 and 6)', () => {
    host();
    expect(roleLine(view())).toEqual({ text: 'STANDBY · ARMED', fg: '#8a90a0' });
    expect(otherLine(view())).toEqual({ text: 'MAIN-PC · MAIN · LIVE · StruKture 0.43.0 build 160 · heard 0.02 s ago · page 60 Hz · 2 paths', fg: '#6ee7b7' });
    host({ watch: 'quiet', quietMs: 1800, limitMs: 3000 });
    expect(roleLine(view()).text).toBe('QUIET 1.8 s — taking over in 1.2 s');
    host({ watch: 'vetoed', veto: 'main-heard' });
    expect(roleLine(view())).toEqual({ text: 'NOT TAKING OVER — it still hears the MAIN on the show network — only the link between the two computers is down', fg: '#f36f7c' });
    host({ armed: false, armWhyNot: 'never-live' });
    expect(roleLine(view())).toEqual({ text: 'STANDBY · NOT ARMED — it has not heard the LIVE computer this session', fg: '#ffc94d' });
    host({ role: 'live', designation: 'MAIN' }, { designation: 'BACKUP', role: 'standby' });
    expect(roleLine(view())).toEqual({ text: 'LIVE · term 3', fg: '#6ee7b7' });
    host({ role: 'live' }, { role: 'live' });
    expect(roleLine(view()).text).toBe('TWO LIVE');
    host({ role: 'ambiguous' });
    expect(roleLine(view()).text).toBe('NOT LIVE — TAKE OVER?');
    host({ corrupt: true });
    expect(roleLine(view()).text).toBe('backup.json could not be read — set the pair up again (↻ NEW TOKEN, SET TOKEN)');
    host({ session: { up: false, sinceMs: null, rttMs: null, offsetMs: null } }, { paired: false });
    act(() => patchBackup({ refusal: 'auth' }));
    expect(otherLine(view())).toEqual({ text: 'found MAIN-PC — its token differs: SET TOKEN here', fg: '#ffc94d' });
    host({ session: { up: false, sinceMs: null, rttMs: null, offsetMs: null }, peer: null });
    expect(otherLine(view())).toEqual({ text: 'not found — is BACKUP on there, on the same network?', fg: '#8a90a0' });
    host({ compat: 'refused' }, { sch: 10 });
    expect(otherLine(view()).text).toBe('MAIN-PC runs another StruKture (schema 10) — nothing is copied');
  });

  it('the lines of THIS COMPUTER and the network', () => {
    host({ held: { osc: 12044, dmx: 3120, timecode: 9400, ltcBlocks: 0, midi: 0, refused: 0, sinceMs: new Date(2026, 9, 23, 20, 41).getTime() } });
    expect(heldLine(view())).toBe('12 044 OSC · 3 120 DMX · 9 400 timecode · 0 MIDI held since 20:41');
    expect(copyLine(view())).toEqual({ text: 'change 482 of 482 · in step', fg: '#6ee7b7' });
    expect(songsLine(view())).toEqual({ text: '18 of 18 ready', fg: '#6ee7b7' });
    expect(listeningLine(view(), NETS)).toEqual({ text: 'TCP 47950 · UDP 47959 on Ethernet 2, Ethernet 3 (link-local)', fg: '#6ee7b7' });
    expect(pathsLine(view(), NETS)).toEqual({ text: 'Ethernet 2 OK · Ethernet 3 (link-local) OK', fg: '#6ee7b7' });
    host({ mirror: { showId: 'show-1', rev: 482, appliedRev: 470, lagParts: 2, lastPartAgoMs: 100 }, files: { queued: 3, doneFiles: 15, totalFiles: 18, bytesLeft: 712 * 1048576, rateBps: (712 * 1048576) / 90, current: '', lastError: '' } });
    act(() => patchBackup({ ownReadiness: readiness({ songsReady: 15, files: { left: 3, bytesLeft: 712 * 1048576 } }) }));
    expect(copyLine(view()).text).toBe('change 470 of 482 — 12 behind');
    expect(songsLine(view()).text).toBe('15 of 18 — 3 copying (712 MB, about 1 min 30 s)');
    act(() => patchBackup({ ownReadiness: readiness({ waitingFull: true }) }));
    expect(copyLine(view()).text).toBe('waiting to copy the new show until this computer stops');
    // Public with StruKture allowed on it: every path passes heartbeats — nothing to say
    host({ publicAdapters: ['Ethernet 2'] });
    expect(listeningLine(view(), NETS)).toEqual({ text: 'TCP 47950 · UDP 47959 on Ethernet 2, Ethernet 3 (link-local)', fg: '#6ee7b7' });
    // the Public network's own path quiet: it keeps the heartbeat out
    const quietShow = { local: '192.168.1.21', adapter: 'Ethernet 2', peer: '192.168.1.20', state: 'quiet' as const, ageMs: 4000 };
    const cable = { local: '169.254.10.2', adapter: 'Ethernet 3', peer: '169.254.10.1', state: 'ok' as const, ageMs: 30 };
    host({ publicAdapters: ['Ethernet 2'] }, { paths: [quietShow, cable] });
    expect(listeningLine(view(), NETS)).toEqual({ text: 'Windows files Ethernet 2 as Public and the heartbeat does not come through — make it Private, or allow StruKture on public networks', fg: '#f36f7c' });
    // a Public cable that passes while the Private show network is quiet: nothing of the Public one to say [R3-P4]
    host({ publicAdapters: ['Ethernet 3'] }, { paths: [quietShow, cable] });
    expect(listeningLine(view(), NETS).fg).toBe('#6ee7b7');
    // [S4] the other computer heard on no path, nor through the session: the Public network is not blamed here (SHOW
    // CHECK says not paired)
    host({ publicAdapters: ['Ethernet 2'] }, { paths: [quietShow, { ...cable, state: 'quiet', ageMs: 4000 }], tcpAgoMs: 4000 });
    expect(listeningLine(view(), NETS).fg).toBe('#6ee7b7');
    // [0.45.0] heard through the pair's TCP session only — a lone Public network passes it but keeps the heartbeat out
    host({ publicAdapters: ['Ethernet 2'] }, { paths: [quietShow], tcpAgoMs: 200 });
    expect(listeningLine(view(), NETS).fg).toBe('#f36f7c');
    // a path the heartbeat takes through a router has no adapter of its own: native names it "routed"
    host({ allowRouted: true }, { paths: [{ local: '', adapter: 'routed', peer: '10.2.0.5', state: 'ok', ageMs: 30 }] });
    expect(pathsLine(view(), NETS)).toEqual({ text: 'routed OK', fg: '#6ee7b7' });
    host({ listening: [], listenError: 'port 47950 is already in use' });
    expect(listeningLine(view(), NETS).text).toBe('NOT LISTENING — port 47950 is already in use');
    host({ role: 'live' }, { role: 'standby' });
    expect(heldLine(view())).toBe('none — this computer is LIVE');
  });

  it('the network list: ALL WIRED NETWORKS first, each adapter, EVERY ADAPTER, a saved one not up', async () => {
    host({ iface: '192.168.9.9' });
    act(() => useBackupSettingsUi.setState({ interfaces: NETS, rev: 2 }));
    expect(row('Network', 'select').opts).toEqual([
      { v: 'wired', name: 'ALL WIRED NETWORKS (suggested)' },
      { v: '192.168.1.21', name: 'Ethernet 2 — 192.168.1.21' },
      { v: '169.254.10.2', name: 'Ethernet 3 — 169.254.10.2 (link-local)' },
      { v: '10.0.0.3', name: 'Wi-Fi — 10.0.0.3 (Wi-Fi)' },
      { v: 'all', name: 'EVERY ADAPTER' },
      { v: '192.168.9.9', name: '192.168.9.9 (not up)' },
    ]);
    row('Network', 'select').set('169.254.10.2');
    await vi.waitFor(() => expect(called('backupConfigure')).toEqual([['backupConfigure', { iface: '169.254.10.2', ifaceName: 'Ethernet 3' }]]));
  });
});

describe('the pairing', () => {
  it('the token is masked; COPY copies it whole and the LOG never prints it; 👁 SHOW TOKEN shows it for 10 s', async () => {
    host();
    const code = row('Pair token', 'code');
    expect(code.text).toBe('••••-••••-••••-••••-EFGH');
    expect(code.copyText).toBe(TOKEN);
    showBackupToken();
    expect(row('Pair token', 'code').text).toBe(TOKEN);
    act(() => useBackupSettingsUi.setState({ tokenShownUntil: Date.now() - 1 }));
    expect(row('Pair token', 'code').text).toBe('••••-••••-••••-••••-EFGH');
    // the rendered COPY
    const written: string[] = [];
    vi.stubGlobal('navigator', { ...navigator, platform: '', clipboard: { writeText: async (t: string) => { written.push(t); } } });
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const el = document.createElement('div'); document.body.append(el);
    const root = createRoot(el);
    useApp.setState({ settingsOpen: true, stTab: 'backup' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    const copy = [...el.querySelectorAll<HTMLElement>('.st-code')].find((c) => c.querySelector('.st-code-label')?.textContent === 'Pair token')!.querySelector<HTMLElement>('.cbtn')!;
    await act(async () => { copy.click(); });
    expect(written).toEqual([TOKEN]);
    await act(async () => { root.unmount(); }); el.remove(); useApp.getState().openSettings(false);
    expect(logEntries().map((e) => e.msg).join('\n')).not.toContain('2345');
  });

  it('↻ NEW TOKEN: the second click 0.6 to 4 s after the first — a double-click is one click, a click at 4.1 s starts over', async () => {
    host({ role: 'live', designation: 'MAIN' }, { designation: 'BACKUP', role: 'standby', armed: false });
    const t0 = Date.now();
    await clickNewToken(t0);
    expect(row(/^↻ NEW TOKEN/, 'action').label).toBe('↻ NEW TOKEN — CLICK AGAIN TO CONFIRM');
    await clickNewToken(t0 + 300);                                                     // the double-click's second half
    expect(called('backupNewToken')).toHaveLength(0);
    await clickNewToken(t0 + 1000);
    expect(called('backupNewToken')).toHaveLength(1);
    expect(row(/^↻ NEW TOKEN/, 'action').label).toBe('↻ NEW TOKEN');
    expect(lines()).toContain('info: Settings › BACKUP — a new pair token: COPY it and SET TOKEN on the other computer, which waits until it has it');
    await clickNewToken(t0 + 10000);
    await clickNewToken(t0 + 14100);                                                   // 4.1 s: a first click again
    expect(called('backupNewToken')).toHaveLength(1);
    await clickNewToken(t0 + 14800);
    expect(called('backupNewToken')).toHaveLength(2);
    expect([CONFIRM_MIN_MS, CONFIRM_MAX_MS]).toEqual([BACKUP_CONFIRM_MIN_MS, BACKUP_CONFIRM_MAX_MS]);
    expect(confirmClick({ action: 'newtoken', firstAt: 100, reason: '' }, 'newtoken', 100 + 599).fire).toBe(false);
    expect(confirmClick({ action: 'newtoken', firstAt: 100, reason: '' }, 'newtoken', 100 + 600).fire).toBe(true);
    expect(confirmClick({ action: 'newtoken', firstAt: 100, reason: '' }, 'newtoken', 100 + 4000).fire).toBe(true);
    expect(confirmClick({ action: 'newtoken', firstAt: 100, reason: '' }, 'newtoken', 100 + 4001)).toEqual({ fire: false, next: { action: 'newtoken', firstAt: 4101, reason: '' } });
  });

  it('↻ NEW TOKEN is disabled while this computer is LIVE and the BACKUP armed', async () => {
    host({ role: 'live', designation: 'MAIN' }, { designation: 'BACKUP', role: 'standby', armed: true });
    expect(row('↻ NEW TOKEN', 'action').disabled).toBe('Not while the STANDBY is armed to take over — make the new token on the STANDBY instead (it lets this pair go), or switch BACKUP off here first');
    await clickNewToken(Date.now());
    await clickNewToken(Date.now() + 1000);
    expect(called('backupNewToken')).toHaveLength(0);
    expect(lines()).toContain('warn: Settings › BACKUP — no new token: not while the STANDBY is armed to take over — make the new token on the STANDBY instead (it lets this pair go), or switch BACKUP off here first');
  });

  it('SET TOKEN commits on blur, never per keystroke; half a token is refused', async () => {
    host();
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const el = document.createElement('div'); document.body.append(el);
    const root = createRoot(el);
    useApp.setState({ settingsOpen: true, stTab: 'backup' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    const field = [...el.querySelectorAll('.st-row')].find((r) => r.querySelector('.lbl')?.textContent === 'Set token')!.querySelector('input')!;
    const type = (v: string) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, v); field.dispatchEvent(new Event('input', { bubbles: true })); };
    act(() => field.focus());
    act(() => type('test 2345'));
    act(() => type('test 2345 6789 abcd efgh'));
    expect(called('backupSetToken')).toHaveLength(0);
    act(() => field.blur());
    await vi.waitFor(() => expect(called('backupSetToken')).toEqual([['backupSetToken', 'test 2345 6789 abcd efgh']]));
    await act(async () => { root.unmount(); }); el.remove(); useApp.getState().openSettings(false);
    await setBackupTokenText('TEST-2345');
    expect(lines()).toContain('warn: Settings › BACKUP — that is not a pair token (20 letters and digits, like 7K3Q-9XWM-2PDA-H4TN-ZB8R)');
    expect(called('backupSetToken')).toHaveLength(1);
  });

  it('the port: the other ports of StruKture are refused with the LOG line; the UNREAL BRIDGE refuses a pair BACKUP is set to', async () => {
    host();
    await setBackupPort('47930');
    await setBackupPort('47901');
    expect(lines()).toContain('warn: Settings › BACKUP — port 47930 not taken: the UNREAL BRIDGE uses 47930 and 47939');
    expect(lines()).toContain('warn: Settings › BACKUP — port 47901 not taken: the heartbeat would take 47910, and the NOTCH BRIDGE uses 47910');
    usePrefs.setState({ unrealBridge: { ...usePrefs.getState().unrealBridge, port: 50110 } });
    await setBackupPort('50101');
    expect(lines()).toContain('warn: Settings › BACKUP — port 50101 not taken: the heartbeat would take 50110, and the UNREAL BRIDGE uses 50110');
    expect(called('backupConfigure')).toHaveLength(0);
    await setBackupPort('48000');
    expect(called('backupConfigure')).toEqual([['backupConfigure', { tcpPort: 48000, udpPort: 48009 }]]);
    expect(row('Port', 'text').val).toBe('48000');
    // Settings › UNREAL BRIDGE now keeps 48000 and 48009 clear too
    const unrealPort = settingsRows('unreal', useSettings.getState()).find((r) => r.kind === 'text' && r.label === 'Port') as Extract<SettingsRow, { kind: 'text' }>;
    unrealPort.set('48009');
    expect(lines()).toContain('warn: Settings › UNREAL BRIDGE — port 48009 not taken: the BACKUP uses 48000 and 48009');
    usePrefs.setState({ unrealBridge: { ...usePrefs.getState().unrealBridge, port: 47930 } });
  });
});

describe('BACKUP off', () => {
  it('is refused on a STANDBY whose LIVE computer is heard — TAKE OVER first; elsewhere it goes to the host', async () => {
    host();
    row('Backup', 'toggle').set();
    await new Promise((r) => setTimeout(r, 0));
    expect(called('backupConfigure')).toHaveLength(0);
    expect(lines()).toContain('warn: Settings › BACKUP — BACKUP stays on: MAIN-PC is LIVE and this computer stands by for it. Press TAKE OVER first, or switch BACKUP off on the LIVE computer.');
    native.refuse = { ok: false, code: 'peer-live', error: 'peer is live' };
    host({}, { heard: false });
    await setBackupOn(false);
    expect(called('backupConfigure')).toEqual([['backupConfigure', { enabled: false }]]);
    native.refuse = null;
    // a MAIN standing by (the BACKUP took over) is told its own button, RECLAIM
    host({ designation: 'MAIN' }, { designation: 'BACKUP', host: 'STAGE-B' });
    await setBackupOn(false);
    expect(lines()).toContain('warn: Settings › BACKUP — BACKUP stays on: STAGE-B is LIVE and this computer stands by for it. Press RECLAIM first, or switch BACKUP off on the LIVE computer.');
    host({ role: 'live' }, { role: 'standby' });
    await setBackupOn(false);
    expect(called('backupConfigure')).toHaveLength(2);
  });
});

describe('BACKUP on', () => {
  it('tells the host whether this page sends the show itself — playing, or a MIDI byte in the last 2 s — so it holds nothing', async () => {
    host({ enabled: false, role: 'off' });
    resetBackupGateForTest();                                      // no MIDI byte sent yet
    await setBackupOn(true);
    useTransport.setState({ playing: true });
    await setBackupOn(true);
    useTransport.setState({ playing: false });
    heldMidiPort(fakeMidiPort()).send([0x90, 60, 100]);           // the lighting desk's note, BACKUP still off
    await setBackupOn(true);
    expect(called('backupConfigure').map((c) => c[1])).toEqual([
      { enabled: true, pageSending: false }, { enabled: true, pageSending: true }, { enabled: true, pageSending: true },
    ]);
    expect(pageSendingNow(performance.now() + 2500)).toBe(false);   // the byte 2.5 s ago, stopped: nothing sent
  });
});

describe('TAKE OVER / RECLAIM (§3.4)', () => {
  const plan = (ownVersion = '') => takeOverPlan(view(), Date.now(), ownVersion);

  it('in step and armed: TAKE OVER on the BACKUP, RECLAIM on the MAIN; two clicks press it, the second 0.6 to 4 s after the first', async () => {
    host();
    expect(plan()).toMatchObject({ show: 'action', word: 'TAKE OVER', force: false, disabled: '', label: 'TAKE OVER', line: '' });
    expect(plan().help).toBe('Make this computer LIVE now; MAIN-PC stands by at the same instant, 0.3 s after the second click — no output goes out twice and none is missed. Click twice — the second click 0.6 to 4 s after the first.');
    host({ designation: 'MAIN' }, { designation: 'BACKUP' });
    expect(plan().word).toBe('RECLAIM');
    expect(row('RECLAIM', 'action')).toMatchObject({ keys: true, helpTitle: 'RECLAIM' });
    const t0 = Date.now();
    act(() => clickTakeOver('', t0));
    expect(plan().label).toBe('RECLAIM — CLICK AGAIN TO CONFIRM');
    act(() => patchBackup({ local: { ...view().local, playing: true } }));
    expect(plan().label).toBe('RECLAIM — CLICK AGAIN TO CONFIRM — between songs is cleanest');
    act(() => clickTakeOver('', t0 + 200));                                           // a double-click is one click
    expect(called('backupTakeOver')).toHaveLength(0);
    act(() => clickTakeOver('', t0 + 900));
    await vi.waitFor(() => expect(called('backupTakeOver')).toEqual([['backupTakeOver', false]]));
    await vi.waitFor(() => expect(plan().label).toMatch(/^RECLAIMING AT \d\d:\d\d:\d\d\.\d…$/));
    expect(plan().busy).toBe(true);
    act(() => clickTakeOver('', Date.now()));                                         // clicks wait for the host's answer
    expect(view().confirm.action).toBeNull();
  });

  it('the ANYWAY form names the first problem, and its press is the operator\'s force', async () => {
    const cases: [string, () => void][] = [
      ['the show here is 12 changes behind', () => host({ mirror: { showId: 'show-1', rev: 482, appliedRev: 470, lagParts: 2, lastPartAgoMs: 100 } })],
      ['3 songs are still copying', () => { host(); act(() => patchBackup({ ownReadiness: readiness({ songsReady: 15, files: { left: 3, bytesLeft: 1 } }) })); }],
      ["this computer's transport is 24 ms off", () => { host(); act(() => patchBackup({ follower: { locked: false, errMs: -24 } })); }],
      ['the two computers run different StruKture versions (0.43.0 · 0.42.0)', () => host({ compat: 'refused' }, { version: '0.42.0' })],
      ['never armed since StruKture started here', () => host({ armed: false, armedSinceMs: null, armWhyNot: 'not-in-sync' })],
      // the host reports armedSinceMs only while armed: a disarm is told by its reason [INTEGRATE]
      ['not armed: the show changed on the MAIN', () => host({ armed: false, armedSinceMs: null, armWhyNot: 'show-changed' })],
      ['MAIN-PC cannot be reached — it stands by when it hears this one', () => host({ session: { up: false, sinceMs: null, rttMs: null, offsetMs: null } }, { heard: false })],
    ];
    for (const [problem, set] of cases) {
      set();
      const p = plan('0.43.0');
      expect([problem, p.force, p.label, p.line]).toEqual([problem, true, 'TAKE OVER ANYWAY', problem]);
      expect(p.help).toContain(`although ${problem}`);
      act(() => clickTakeOver('0.43.0', Date.now()));
      expect(plan('0.43.0').label).toBe(`TAKE OVER ANYWAY — CLICK AGAIN: ${problem}`);
    }
    act(() => clickTakeOver('0.43.0', Date.now() + 1000));
    await vi.waitFor(() => expect(called('backupTakeOver')).toEqual([['backupTakeOver', true]]));
    expect(native.problems).toEqual(['no-session']);                                  // the host's `forced` LOG line names it
  });

  it('nobody LIVE (NOT LIVE, or both STANDBY): this computer goes LIVE at once', () => {
    host({ role: 'ambiguous' });
    expect(plan()).toMatchObject({ force: true, label: 'TAKE OVER', line: '', problem: 'nobody is LIVE — this computer goes LIVE' });
    act(() => clickTakeOver('', Date.now()));
    expect(plan().label).toBe('TAKE OVER — CLICK AGAIN: nobody is LIVE — this computer goes LIVE');
    host({}, { role: 'standby' });
    expect(plan().force).toBe(true);
  });

  it('disabled, with the reason as its hover and the grey line under it', () => {
    const cases: [string, () => void][] = [
      ['BACKUP is off on this computer.', () => host({ enabled: false, role: 'off' })],
      ['A handover is already under way.', () => host({ watch: 'handover' })],
      ['BACKUP is still finding the other computer — a few seconds.', () => host({ role: 'boot' })],
      ["This computer's page is not running — it cannot take over.", () => host({ armed: false, armWhyNot: 'page' })],
      ['Not paired with the other computer — Settings › BACKUP › Other computer says why.', () => { host({ session: { up: false, sinceMs: null, rttMs: null, offsetMs: null } }, { paired: false }); act(() => patchBackup({ refusal: 'auth' })); }],
    ];
    for (const [why, set] of cases) {
      set();
      expect([why, plan().disabled, plan().line]).toEqual([why, why, why]);
      expect(row(/^(TAKE OVER|RECLAIM)/, 'action').disabled).toBe(why);
      act(() => clickTakeOver('', Date.now()));
      expect(view().confirm.action).toBeNull();
    }
    expect(called('backupTakeOver')).toHaveLength(0);
  });

  it('what the host answered shows for 10 s: did not reach, refused, a precondition (then ANYWAY), a song switching', async () => {
    const press = async (says: string, where: 'label' | 'disabled' = 'label') => {
      const n = called('backupTakeOver').length;
      act(() => setBackupConfirm({ action: null, firstAt: 0, reason: '' }));
      act(() => clickTakeOver('', Date.now() - 1000));
      act(() => clickTakeOver('', Date.now()));
      await vi.waitFor(() => expect(called('backupTakeOver')).toHaveLength(n + 1));
      await vi.waitFor(() => expect(plan()[where]).toBe(says));
    };
    host();
    native.takeOver = { ok: false, code: 'no-ack', reason: '' };
    await press('TAKE OVER did not reach MAIN-PC — nothing changed');
    native.takeOver = { ok: false, code: 'refused', reason: 'it is switching songs' };
    await press('TAKE OVER refused by MAIN-PC: it is switching songs — nothing changed');
    native.takeOver = { ok: false, code: 'not-in-sync', reason: '' };
    await press('TAKE OVER not taken: this computer is not in step with the LIVE one — nothing changed');
    act(() => setBackupConfirm({ action: null, firstAt: 0, reason: '' }));
    expect(plan()).toMatchObject({ force: true, label: 'TAKE OVER ANYWAY', line: 'this computer is not in step with the LIVE one' });
    resetTakeOverForTest();
    native.takeOver = { ok: false, code: 'switching', reason: '' };
    await press('MAIN-PC is switching songs — wait a moment.', 'disabled');           // the button waits, and says why
    act(() => setBackupConfirm({ action: null, firstAt: 0, reason: '' }));
    expect(plan()).toMatchObject({ disabled: 'MAIN-PC is switching songs — wait a moment.', line: 'MAIN-PC is switching songs — wait a moment.' });
    resetTakeOverForTest();
    // a handover that failed after the press was taken
    act(() => noteTakeOverEvent({ code: 'handover-failed', why: 'no-ack' }));
    expect(plan().label).toBe('TAKE OVER did not reach MAIN-PC — nothing changed');
    act(() => noteTakeOverEvent({ code: 'handover-done' }));
    expect(plan().label).toBe('TAKE OVER');
  });

  it('the native peer\'s own refusal codes: busy waits, LIVE already and BACKUP off offer no ANYWAY (INTEGRATE)', () => {
    const out = (code: string) => takeOverOutcome('TAKE OVER', { ok: false, code, reason: '' }, 'MAIN-PC', Date.now());
    expect(out('busy')).toMatchObject({ text: 'A handover is already under way.', refusal: { code: 'busy', anyway: false } });
    expect(out('live')).toEqual({ text: 'TAKE OVER not taken: this computer is LIVE already', refusal: null });
    expect(out('off')).toEqual({ text: 'TAKE OVER not taken: BACKUP is off on this computer', refusal: null });
    expect(out('show')).toMatchObject({ text: 'TAKE OVER not taken: the two computers hold different shows — nothing changed', refusal: { anyway: true } });
  });

  it('the readiness tells never armed from a disarm: the host reports armedSinceMs only while armed (INTEGRATE)', () => {
    const armedLine = () => view().readiness.find((r) => r.key === 'armed')?.text;
    host({ armed: false, armedSinceMs: null, armWhyNot: 'never-live', inSync: false });
    expect(armedLine()).toBe('Never armed this session — it does not take over by itself');
    host({ armed: false, armedSinceMs: null, armWhyNot: 'versions', inSync: false });
    expect(armedLine()).toBe('Not armed — the versions differ');
  });

  it('the nobody-LIVE press tells the host so (its `forced` LOG line)', async () => {
    host({ role: 'ambiguous' });
    expect(plan().problemCode).toBe('nobody-live');
    act(() => clickTakeOver('', Date.now() - 1000));
    act(() => clickTakeOver('', Date.now()));
    await vi.waitFor(() => expect(native.problems).toEqual(['nobody-live']));
  });
  it('on the LIVE computer: a note, no button', () => {
    host({ role: 'live', designation: 'MAIN' }, { role: 'standby', designation: 'BACKUP' });
    expect(plan()).toMatchObject({ show: 'live-note', label: 'LIVE — TAKE OVER on the other computer hands the show over' });
  });
});
