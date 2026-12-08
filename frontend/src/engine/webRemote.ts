/**
 * WEB REMOTE [0.44.0] — the desktop side of the phone page (Settings › WEB REMOTE; the host's WebRemoteServer).
 *
 * The host serves the page and answers a paired phone's polls with the snapshot published here (webRemoteSnapshot.ts).
 * A phone's button arrives as a `strukture_webremote` event; it runs through handleMcpRequest like a model's call —
 * so it is a LOG line under `mcp` ending "— WEB REMOTE · <phone>", it never moves a view (quiet), and a STANDBY refuses
 * it (H3) — but only the buttons the phone page has (remoteCall) and only while the access is CONTROL.
 *
 * This computer's settings (prefs), never the show's: a BACKUP pair each has its own.
 */
import { create } from 'zustand';
import { hasNativeFunction, invoke, isNative, onNativeEvent } from '@/bridge/juce';
import { setWebRemotePrefs, usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';
import { newRemoteSecret, remoteCall, webRemotePortProblem, type RemoteAccess } from './webRemoteProtocol';

export interface RemotePhone { id: string; name: string; address: string; agoMs: number }

export interface WebRemoteStatus {
  running: boolean; port: number; address: string; error: string; errorCode: string;
  pin: string; pinRetired: boolean; access: RemoteAccess; phones: RemotePhone[]; calls: number;
  urls: string[]; pageMissing: boolean;
  /** what the PIN looks like on screen: hidden until SHOW PIN (shoulder-surfing at a show) */
  pinShownUntil: number;
  /** FORGET PHONES' first click (ms), until the second within 4 s */
  forgetArmedAt: number;
  rev: number;
}

const IDLE: Omit<WebRemoteStatus, 'rev' | 'pinShownUntil' | 'forgetArmedAt'> = {
  running: false, port: 0, address: '', error: '', errorCode: '', pin: '', pinRetired: false, access: 'view', phones: [], calls: 0, urls: [], pageMissing: false,
};

export const useWebRemote = create<WebRemoteStatus>(() => ({ ...IDLE, pinShownUntil: 0, forgetArmedAt: 0, rev: 0 }));

/** a phone seen within this long counts as connected */
export const PHONE_LIVE_MS = 10_000;
const LOG_SRC = 'remote';

type Native = Partial<Omit<WebRemoteStatus, 'rev' | 'pinShownUntil' | 'forgetArmedAt'>> & { events?: { seq: number; level: string; text: string }[]; eventSeq?: number } | null | undefined;

let lastEvent = -1;

function apply(s: Native): void {
  if (!s || typeof s !== 'object') return;
  const phones = Array.isArray(s.phones) ? s.phones.map((p) => ({ id: String(p?.id ?? ''), name: String(p?.name ?? ''), address: String(p?.address ?? ''), agoMs: Number(p?.agoMs) || 0 })) : [];
  useWebRemote.setState((st) => ({
    running: !!s.running, port: Number(s.port) || 0, address: String(s.address ?? ''), error: String(s.error ?? ''), errorCode: String(s.errorCode ?? ''),
    pin: String(s.pin ?? ''), pinRetired: !!s.pinRetired, access: s.access === 'control' ? 'control' : 'view', phones, calls: Number(s.calls) || 0,
    urls: Array.isArray(s.urls) ? s.urls.map(String) : [], pageMissing: !!s.pageMissing, rev: st.rev + 1,
  }));
  // the host's own lines (a phone paired, wrong PINs, a retired PIN) — each once
  const events = Array.isArray(s.events) ? s.events : [];
  if (lastEvent < 0) { lastEvent = Number(s.eventSeq) || 0; return; }
  for (const e of events) {
    if (!(Number(e.seq) > lastEvent)) continue;
    lastEvent = Number(e.seq);
    log(e.level === 'warn' ? 'warn' : e.level === 'error' ? 'error' : 'info', LOG_SRC, String(e.text));
  }
}

export function webRemoteAvailable(): boolean {
  return isNative() && hasNativeFunction('webRemoteStart');
}

export async function refreshWebRemote(): Promise<void> {
  if (!webRemoteAvailable()) return;
  try { apply(await invoke<Native>('webRemoteStatus', [])); } catch { /* an older host */ }
}

// ---------- the snapshot ----------

let publishTimer: ReturnType<typeof setInterval> | null = null;
let statusTimer: ReturnType<typeof setInterval> | null = null;
let lastPublished = '';
// the engine modules the snapshot reads, loaded with the server (Settings imports this file without pulling them in)
let snapshotOf: (() => unknown) | null = null;

/** one snapshot to the host, when it differs from the last */
export function publishRemoteSnapshot(): void {
  if (!snapshotOf) return;
  let text: string;
  try { text = JSON.stringify(snapshotOf()); } catch { return; }
  if (text === lastPublished) return;
  lastPublished = text;
  void invoke('webRemotePublish', [text]).catch(() => { lastPublished = ''; });
}

async function startLoops(): Promise<void> {
  if (!snapshotOf) snapshotOf = (await import('./webRemoteSnapshot')).buildRemoteSnapshot;
  if (!publishTimer) publishTimer = setInterval(publishRemoteSnapshot, 250);
  if (!statusTimer) statusTimer = setInterval(() => { void refreshWebRemote(); }, 2000);
  publishRemoteSnapshot();
}

function stopLoops(): void {
  if (publishTimer) clearInterval(publishTimer);
  if (statusTimer) clearInterval(statusTimer);
  publishTimer = statusTimer = null;
  lastPublished = '';
}

// ---------- on and off ----------

/** Start (or restart) the server as the prefs say. */
export async function startWebRemote(): Promise<boolean> {
  if (!webRemoteAvailable()) { log('warn', LOG_SRC, 'the WEB REMOTE runs in the desktop app'); return false; }
  let p = usePrefs.getState().webRemote;
  if (!p.secret) { setWebRemotePrefs({ secret: newRemoteSecret() }); p = usePrefs.getState().webRemote; }
  if (!p.iface) { log('warn', LOG_SRC, 'WEB REMOTE — pick a network in Settings › WEB REMOTE first'); return false; }
  const clash = webRemotePortProblem(p.port);
  if (clash) { log('warn', LOG_SRC, `WEB REMOTE did not start — port ${p.port}: ${clash}; choose another Port in Settings › WEB REMOTE`); return false; }
  try {
    apply(await invoke<Native>('webRemoteStart', [{ port: p.port, address: p.iface, routed: p.allowRouted, control: p.access === 'control', secret: p.secret }]));
  } catch (e) {
    log('error', LOG_SRC, `WEB REMOTE did not start · ${(e as Error).message}`);
    return false;
  }
  const s = useWebRemote.getState();
  if (!s.running) {
    log('error', LOG_SRC, `WEB REMOTE did not start · ${s.error || 'unknown error'}`);
    stopLoops();
    return false;
  }
  log('info', LOG_SRC, `WEB REMOTE on — open ${s.urls[0] || `http://<this computer>:${s.port}/`} on a phone and type the PIN from Settings › WEB REMOTE · phones ${p.access === 'control' ? 'CONTROL the show' : 'VIEW ONLY'}`);
  if (s.pageMissing) log('warn', LOG_SRC, 'WEB REMOTE — the phone page is missing from this install (UI/remote); reinstall StruKture');
  await startLoops();
  return true;
}

export async function stopWebRemote(quiet = false): Promise<void> {
  stopLoops();
  if (!webRemoteAvailable()) return;
  try { apply(await invoke<Native>('webRemoteStop', [])); } catch { /* ignore */ }
  if (!quiet) log('info', LOG_SRC, 'WEB REMOTE off — phones see "StruKture is not answering"');
}

export async function setWebRemoteOn(on: boolean): Promise<void> {
  setWebRemotePrefs({ on });
  if (on) await startWebRemote(); else await stopWebRemote();
}

/** Port, network or routed changed: restart if running (phones reconnect by themselves; the PIN stays). */
async function restartIfRunning(): Promise<void> {
  if (useWebRemote.getState().running) { await stopWebRemote(true); await startWebRemote(); }
}

/** Settings › WEB REMOTE › Port: refused with a LOG line when another part of StruKture uses it. */
export async function setWebRemotePort(port: number): Promise<boolean> {
  const why = webRemotePortProblem(port);
  if (why) { log('warn', LOG_SRC, `Settings › WEB REMOTE — port ${port} not taken: ${why}`); return false; }
  if (port === usePrefs.getState().webRemote.port) return true;
  setWebRemotePrefs({ port });
  await restartIfRunning();
  return true;
}

export async function setWebRemoteNetwork(iface: string, ifaceName: string): Promise<void> {
  setWebRemotePrefs({ iface, ifaceName });
  await restartIfRunning();
}

export async function setWebRemoteRouted(allowRouted: boolean): Promise<void> {
  setWebRemotePrefs({ allowRouted });
  if (!webRemoteAvailable()) return;
  try { apply(await invoke<Native>('webRemoteAccess', [usePrefs.getState().webRemote.access === 'control', allowRouted])); } catch { /* ignore */ }
}

/** VIEW ONLY / CONTROL: at once, for every paired phone. */
export async function setWebRemoteAccess(access: RemoteAccess): Promise<void> {
  setWebRemotePrefs({ access });
  log(access === 'control' ? 'warn' : 'info', LOG_SRC, access === 'control'
    ? 'WEB REMOTE — paired phones can CONTROL the show now (PLAY, STOP, songs, BLACKOUT, PANIC)'
    : 'WEB REMOTE — paired phones are VIEW ONLY now');
  if (!webRemoteAvailable()) return;
  try { apply(await invoke<Native>('webRemoteAccess', [access === 'control', usePrefs.getState().webRemote.allowRouted])); } catch { /* ignore */ }
}

/** NEW PIN: the old PIN stops pairing; phones already paired keep working. */
export async function newWebRemotePin(): Promise<void> {
  if (!webRemoteAvailable()) return;
  try { apply(await invoke<Native>('webRemoteNewPin', [])); } catch { /* ignore */ }
}

/** SHOW PIN: the PIN on screen for 30 s. */
export function showWebRemotePin(): void {
  useWebRemote.setState((s) => ({ pinShownUntil: Date.now() + 30_000, rev: s.rev + 1 }));
  setTimeout(() => useWebRemote.setState((s) => ({ rev: s.rev + 1 })), 30_100);
}

/**
 * FORGET PHONES: two clicks within 4 s. A new secret — every paired phone must pair again with the PIN — and a new PIN.
 * Returns true when it was done (the second click).
 */
export async function forgetWebRemotePhones(at = Date.now()): Promise<boolean> {
  const armed = useWebRemote.getState().forgetArmedAt;
  if (!armed || at - armed > 4000) {
    useWebRemote.setState((s) => ({ forgetArmedAt: at, rev: s.rev + 1 }));
    return false;
  }
  useWebRemote.setState((s) => ({ forgetArmedAt: 0, rev: s.rev + 1 }));
  setWebRemotePrefs({ secret: newRemoteSecret() });
  log('warn', LOG_SRC, 'WEB REMOTE — every phone forgotten; each must pair again with the new PIN');
  // the host makes a new PIN and forgets the phones it listed when it starts with the new secret; stopped, it starts so later
  await newWebRemotePin();
  if (useWebRemote.getState().running) {
    await stopWebRemote(true);
    await startWebRemote();
  }
  return true;
}

// ---------- a phone's button ----------

interface CallPayload { id?: unknown; tool?: unknown; args?: unknown; device?: unknown; name?: unknown; address?: unknown }

async function respond(id: string, result: unknown, error: string): Promise<void> {
  try { await invoke('webRemoteRespond', [id, result, error]); } catch { /* the phone's request times out */ }
}

/** Run one phone call: the button's own checks, then the MCP layer (LOG line, STANDBY refusal). */
export async function handleRemoteCall(c: CallPayload): Promise<{ ok: boolean; text: string }> {
  const name = String(c.name || 'a phone').slice(0, 32);
  const caller = { id: `remote:${String(c.device || '').slice(0, 16)}`, name: `WEB REMOTE · ${name}` };
  if (usePrefs.getState().webRemote.access !== 'control') {
    log('warn', 'mcp', `${String(c.tool).slice(0, 40)} · refused: phones are VIEW ONLY (Settings › WEB REMOTE) — ${caller.name}`);
    return { ok: false, text: 'phones are VIEW ONLY — Settings › WEB REMOTE on the show computer' };
  }
  const call = remoteCall(c.tool, c.args);
  if ('refused' in call) {
    log('warn', 'mcp', `${String(c.tool).slice(0, 40)} · refused: ${call.refused} — ${caller.name}`);
    return { ok: false, text: call.refused };
  }
  const { handleMcpRequest } = await import('./mcp');
  const r = await handleMcpRequest('tools/call', { name: call.tool, arguments: { ...call.args, quiet: true } }, caller) as { content?: { text?: string }[]; isError?: boolean };
  return { ok: !r?.isError, text: String(r?.content?.[0]?.text ?? '') };
}

let booted = false;

/** App start: the event listener, and the server when it was on. */
export function bootWebRemote(): void {
  if (booted) return;
  booted = true;
  if (!isNative()) return;
  onNativeEvent('strukture_webremote', (payload: unknown) => {
    const p = payload as { call?: CallPayload; event?: boolean } | null;
    if (p?.event) { void refreshWebRemote(); return; }
    const c = p?.call;
    if (!c || typeof c.id !== 'string') return;
    void handleRemoteCall(c)
      .then((r) => respond(c.id as string, r.ok ? { text: r.text } : null, r.ok ? '' : r.text || 'refused'))
      .catch((e) => respond(c.id as string, null, (e as Error).message || 'failed'));
  });
  if (usePrefs.getState().webRemote.on && webRemoteAvailable()) void startWebRemote();
  else void refreshWebRemote();
}

export function resetWebRemoteForTest(): void {
  stopLoops();
  booted = false;
  lastEvent = -1;
  useWebRemote.setState({ ...IDLE, pinShownUntil: 0, forgetArmedAt: 0, rev: 0 });
}
