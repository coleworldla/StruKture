/**
 * Settings › SHOTZ BRIDGE's actions [0.51.0]: the switch, the network, the port, routed computers, the token (COPY, SHOW for
 * 10 s, NEW TOKEN on a second click, SET TOKEN) and the boot. The network glue is engine/shotzBridgeLink.ts'. These settings
 * belong to this computer (prefs), never to the show; BACKUP copies none of them; no MCP tool reaches them.
 */
import { create } from 'zustand';
import { log, logRepeat } from '@/log/log';
import { setShotzBridgePrefs, usePrefs } from '@/persist/prefs';
import {
  cancelShotzRetry, clearShotzLockouts, newShotzToken, refreshShotzInterfaces, refreshShotzStatus, setShotzToken, shotzPortsInUse, shotzToken,
  startShotzBridge, stopShotzBridge, useShotzLink,
} from './shotzBridgeLink';
import { normalizeUnrealToken, isUnrealToken } from './unrealProtocol';
import { shotzBridgeAvailable, shotzBridgePortProblem, type ShotzBridgePrefs } from './shotzBridgeProtocol';

export const SHOTZ_TOKEN_SHOW_MS = 10000;
export const SHOTZ_TOKEN_CONFIRM_MS = 4000;

export interface ShotzBridgeView {
  /** the whole token while SHOW shows it ('' otherwise: the status never carries it) */
  shownToken: string;
  tokenShownUntil: number;
  tokenConfirmUntil: number;
  rev: number;
}
export const useShotzBridge = create<ShotzBridgeView>(() => ({ shownToken: '', tokenShownUntil: 0, tokenConfirmUntil: 0, rev: 0 }));
const set = (patch: Partial<ShotzBridgeView>) => useShotzBridge.setState((s) => ({ ...patch, rev: s.rev + 1 }));
const prefs = (): ShotzBridgePrefs => usePrefs.getState().shotzBridge;
const say = (e: unknown) => log('warn', 'shotz', `SHOTZ BRIDGE — ${(e as Error).message}`);

/** At start (App.tsx), in the desktop app: the host's status, and the bridge started when its switch is on. */
export function bootShotzBridge(): void {
  if (!shotzBridgeAvailable().ok) return;
  void refreshShotzStatus();
  if (prefs().on) void startShotzBridge().catch(say);
}

/** The switch: on listens on the network chosen (THIS COMPUTER ONLY by default); off lets every SHOTZ go. */
export async function setShotzBridgeOn(on: boolean): Promise<void> {
  if (on) {
    const a = shotzBridgeAvailable();
    if (!a.ok) { logRepeat('warn', 'shotz', 'shotz-switch-refused', `Settings › SHOTZ BRIDGE — ${a.reason}`); return; }
    setShotzBridgePrefs({ on: true });
    try { await startShotzBridge(); } catch (e) { say(e); }
    return;
  }
  // off at once, before the stop is awaited: a 5 s try due meanwhile would otherwise start the bridge behind the switch
  cancelShotzRetry();
  setShotzBridgePrefs({ on: false });
  try { await stopShotzBridge(); } catch (e) { say(e); }
}

/** The network, the port and routed computers: saved, and the bridge restarted (or reconfigured) when on. */
export async function setShotzBridgeNet(patch: Partial<Pick<ShotzBridgePrefs, 'iface' | 'ifaceName' | 'port' | 'allowRouted'>>): Promise<void> {
  const pf = prefs();
  if (patch.port !== undefined) {
    const why = shotzBridgePortProblem(patch.port, shotzPortsInUse());
    if (why) { log('warn', 'shotz', `Settings › SHOTZ BRIDGE — port ${String(patch.port)} not taken: ${why}`); return; }
  }
  const next: Partial<ShotzBridgePrefs> = { ...patch };
  if (patch.iface !== undefined && patch.ifaceName === undefined) next.ifaceName = useShotzLink.getState().interfaces.find((n) => n.address === patch.iface)?.name ?? '';
  const changed = (Object.keys(next) as (keyof ShotzBridgePrefs)[]).some((k) => next[k] !== pf[k]);
  if (!changed) return;
  setShotzBridgePrefs(next);
  if (prefs().on) { try { await startShotzBridge(); } catch (e) { say(e); } }
}

/** ↻ REFRESH NETWORKS: the adapters listed again and, with the switch on and the bridge not listening, a start tried now. */
export async function refreshShotzNetworks(): Promise<void> {
  try { await refreshShotzInterfaces(); } catch (e) { say(e); return; }
  if (!prefs().on || useShotzLink.getState().status?.running !== false) return;
  try { await startShotzBridge(); } catch (e) { say(e); }
}

/** 👁 SHOW: the whole token for 10 s (asked of the host; the status never carries it); lifts every lockout. */
export async function showShotzToken(): Promise<void> {
  try {
    const token = await shotzToken();
    set({ shownToken: token, tokenShownUntil: Date.now() + SHOTZ_TOKEN_SHOW_MS });
    setTimeout(() => { if (Date.now() >= useShotzBridge.getState().tokenShownUntil) set({ shownToken: '' }); }, SHOTZ_TOKEN_SHOW_MS + 50);
    void clearShotzLockouts();
    log('info', 'shotz', 'Settings › SHOTZ BRIDGE — the token is shown for 10 s');
  } catch (e) { say(e); }
}

/** COPY: the whole token onto the clipboard, never into the LOG; lifts every lockout. */
export async function copyShotzToken(): Promise<void> {
  try {
    const token = await shotzToken();
    if (!token) { log('warn', 'shotz', 'SHOTZ BRIDGE — the token is made when the bridge first starts: switch it on first'); return; }
    if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
    await navigator.clipboard.writeText(token);
    log('info', 'shotz', 'SHOTZ BRIDGE token copied to the clipboard — paste it into SHOTZ on the other computer');
    void clearShotzLockouts();
  } catch {
    log('warn', 'shotz', 'the clipboard is not available — press SHOW and type the token into SHOTZ');
  }
}

/** NEW TOKEN: the first click asks, a second within 4 s makes it (the host's event says so; every SHOTZ pairs again). */
export async function askNewShotzToken(): Promise<void> {
  const now = Date.now();
  if (now >= useShotzBridge.getState().tokenConfirmUntil) { set({ tokenConfirmUntil: now + SHOTZ_TOKEN_CONFIRM_MS }); return; }
  set({ tokenConfirmUntil: 0, shownToken: '', tokenShownUntil: 0 });
  try { await newShotzToken(); } catch (e) { log('warn', 'shotz', `Settings › SHOTZ BRIDGE — ${(e as Error).message}`); }
}

/** SET TOKEN: the token the other computer of a BACKUP pair has, or the one SHOTZ holds. The LOG never prints it. */
export async function setShotzTokenText(text: string): Promise<void> {
  const norm = normalizeUnrealToken(text);
  if (!isUnrealToken(norm)) { log('warn', 'shotz', 'Settings › SHOTZ BRIDGE — that is not a SHOTZ BRIDGE token (20 letters and digits, like 7K3Q-9XWM-2PDA-H4TN-ZB8R)'); return; }
  try {
    const r = await setShotzToken(norm);
    if (!r.ok) log('warn', 'shotz', `Settings › SHOTZ BRIDGE — ${r.error}`);
    set({ shownToken: '', tokenShownUntil: 0 });
  } catch (e) { log('warn', 'shotz', `Settings › SHOTZ BRIDGE — ${(e as Error).message}`); }
}
