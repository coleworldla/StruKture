/**
 * BACKUP STRUKTURE [0.43.0] — the page holds (H1 Web MIDI, H2 the two Web Audio exits, H3 MCP writes) and the page's
 * BACKUP flags, read synchronously by every sender: one boolean read, no store, no import (a leaf). Native is the
 * authority (the OutputGate holds every network path below the page); these holds only make a STANDBY page send less —
 * Web MIDI and Web Audio never pass through the host, so they are held here.
 *
 * Every hold starts from the boot user script (`window.__STRUKTURE_BACKUP_BOOT__`, run before the page's first module):
 * all held on a computer with BACKUP on, all open without it. Only backupNative.ts changes them — from the inbox's
 * `holds`, every `beat` and every status (level-triggered, X1), so a page that reloads under a LIVE host opens its holds
 * within one beat.
 *
 * A held MIDI port drops every byte silently and never throws, except the note-offs of notes this computer really sent
 * on it: only this computer can release its own port's notes. A LIVE page whose frames stopped for over a second is
 * MIDI-suspect until a beat newer than the freeze says LIVE again — a page demoted while it was frozen sends no stale burst.
 */
import type { BackupBoot, PageHolds } from './backupProtocol';

export type HeldPath = 'osc' | 'dmx' | 'midi' | 'audio';

declare global {
  interface Window {
    __STRUKTURE_BACKUP_BOOT__?: BackupBoot;
    __STRUKTURE_BACKUP_Q__?: unknown[];
    __STRUKTURE_BACKUP_IN__?: (m: unknown) => void;
  }
}

const PATHS: readonly HeldPath[] = ['osc', 'dmx', 'midi', 'audio'];
const OPEN: Readonly<Record<HeldPath, boolean>> = Object.freeze({ osc: false, dmx: false, midi: false, audio: false });

let on = false;
let role = 'off';
let epoch = 0;
let holds: Record<HeldPath, boolean> = { ...OPEN };
let booted = false;

function readBoot(): BackupBoot | undefined {
  try { return typeof window !== 'undefined' ? window.__STRUKTURE_BACKUP_BOOT__ : undefined; } catch { return undefined; }
}

/** the boot script's word, once (lazily: a test sets the window flag before its first read) */
function boot(): void {
  if (booted) return;
  booted = true;
  const b = readBoot();
  on = !!b?.enabled;
  role = on ? 'boot' : 'off';
  holds = on ? { osc: b?.holds?.osc !== false, dmx: b?.holds?.dmx !== false, midi: b?.holds?.midi !== false, audio: b?.holds?.audio !== false } : { ...OPEN };
}

/** BACKUP is on for this computer: the boot script's word, then the host's. */
export function backupOn(): boolean {
  boot();
  return on;
}

/** Not LIVE while BACKUP is on — booting, ambiguous or STANDBY: the transport follows and edits are the LIVE computer's. */
export function isStandbyNow(): boolean {
  boot();
  return on && role !== 'live';
}

/** The page's last word of the role ('off' with BACKUP off) and its epoch. */
export function backupRoleNow(): { role: string; epoch: number } {
  boot();
  return { role, epoch };
}

/** Is this path held now? Synchronous: every sender asks right before it sends. */
export function outputsHeld(p: HeldPath): boolean {
  boot();
  return on && holds[p];
}

/** The page holds as they stand. */
export function pageHolds(): Readonly<Record<HeldPath, boolean>> {
  boot();
  return on ? { ...holds } : OPEN;
}

const holdListeners = new Set<(h: Readonly<Record<HeldPath, boolean>>) => void>();

/** A hold changed (clock.ts's audio exits ramp on it). Returns the unsubscribe. */
export function onHoldsChanged(fn: (h: Readonly<Record<HeldPath, boolean>>) => void): () => void {
  holdListeners.add(fn);
  return () => { holdListeners.delete(fn); };
}

/**
 * backupNative only: the host's holds, role and epoch. A role 'off' switches the page's BACKUP off (every hold reads
 * open), any other role on — but 'listen' (X19's first switch-on) leaves the page's role as it stands. A path left out
 * keeps its hold. The host's holds are kept while the page is off: a holds state that arrives before the role that turns
 * the page on (a switch-on: the hold, then boot) is the page's holds from that role on — backupNative never applies the
 * same stamp twice.
 */
export function setPageHolds(h: Partial<Record<HeldPath, boolean>>, r?: string, e?: number): void {
  boot();
  const before = pageHolds();
  if (r !== undefined && r !== 'listen') {
    role = r || 'off';
    on = role !== 'off';
  }
  if (e !== undefined && Number.isFinite(e)) epoch = e;
  for (const p of PATHS) if (typeof h[p] === 'boolean') holds[p] = h[p] as boolean;
  const after = pageHolds();
  if (PATHS.some((p) => before[p] !== after[p])) {
    // a path that opens starts its count again (the counters say what was held since the holds last closed)
    if (PATHS.some((p) => before[p] && !after[p])) heldSinceRelease = { osc: 0, dmx: 0, midi: 0 };
    for (const fn of holdListeners) { try { fn(after); } catch { /* a listener never blocks a hold */ } }
  }
  if (role !== 'live') { suspect = false; suspectMono = null; }
}

/** backupNative only: BACKUP switched on or off on this computer (a status); off, every hold reads open. */
export function setBackupEnabled(enabled: boolean): void {
  boot();
  if (enabled === on) return;
  if (enabled) setPageHolds({}, role === 'off' ? 'boot' : role);
  else setPageHolds({}, 'off');
}

// ---------- counters ----------

let heldDelta = { osc: 0, dmx: 0, midi: 0 };
let heldSinceRelease = { osc: 0, dmx: 0, midi: 0 };

/** A send that a hold kept back: `n` packets, frames or MIDI messages. Never a LOG line. */
export function noteHeld(p: 'osc' | 'dmx' | 'midi', n = 1): void {
  if (!(n > 0)) return;
  heldDelta[p] += n;
  heldSinceRelease[p] += n;
}

/** What was held since the last take (the push reports it), and starts over. */
export function takeHeldCounts(): { osc: number; dmx: number; midi: number } {
  const out = heldDelta;
  heldDelta = { osc: 0, dmx: 0, midi: 0 };
  return out;
}

/** What the page held since its holds last opened (Settings › BACKUP › Outputs held, the readiness). */
export function heldTotals(): { osc: number; dmx: number; midi: number } {
  return { ...heldSinceRelease };
}

// ---------- H1: Web MIDI ----------

interface MidiLike { send(d: number[], ts?: number): void; name?: string }

const wrapped = new WeakMap<object, unknown>();
const proxies = new WeakSet<object>();
let midiSentAt = -Infinity;

/** When a Web MIDI byte last left an open port (perf ms; -Infinity before any): BACKUP switched on tells the host the page sends. */
export function lastMidiSentAt(): number {
  return midiSentAt;
}

/** the length of the MIDI message whose status byte is at d[i] */
function msgLen(d: ArrayLike<number>, i: number): number {
  const st = d[i] & 0xff;
  if (st < 0x80) return 1;
  const t = st & 0xf0;
  if (t === 0xc0 || t === 0xd0) return 2;
  if (t !== 0xf0) return 3;
  if (st === 0xf0) { let j = i + 1; while (j < d.length && (d[j] & 0xff) !== 0xf7) j++; return Math.min(d.length, j + 1) - i; }
  return st === 0xf1 || st === 0xf3 ? 2 : st === 0xf2 ? 3 : 1;
}

/** each message of a send: its bytes, and its note key when it is a note-on (velocity > 0) or a note-off */
function messages(d: ArrayLike<number>): { bytes: number[]; on: string | null; off: string | null }[] {
  const out: { bytes: number[]; on: string | null; off: string | null }[] = [];
  for (let i = 0; i < d.length;) {
    const n = Math.max(1, msgLen(d, i));
    const bytes = Array.from({ length: Math.min(n, d.length - i) }, (_, k) => d[i + k] & 0xff);
    const t = bytes[0] & 0xf0, key = `${bytes[0] & 0x0f}|${bytes[1] ?? 0}`;
    const isOn = t === 0x90 && bytes.length >= 3 && bytes[2] > 0;
    const isOff = bytes.length >= 3 && (t === 0x80 || (t === 0x90 && bytes[2] === 0));
    out.push({ bytes, on: isOn ? key : null, off: isOff ? key : null });
    i += n;
  }
  return out;
}

/**
 * Wrap a Web MIDI output (or any `{send}` port) so the MIDI hold applies to it: the same port gives the same wrapper, and
 * everything but `send` reads through to the port. Open: the bytes go out as before (a throw propagates — noteOn's own
 * bookkeeping is unchanged) and the note-ons that left are remembered. Held or suspect: a note-off of a note this port
 * really sounded passes (and is forgotten); every other byte is dropped, counted, and nothing throws.
 */
export function heldMidiPort<T extends { send(d: number[]): void; name?: string }>(port: T): T {
  if (!port || typeof port !== 'object') return port;
  if (proxies.has(port)) return port;
  const have = wrapped.get(port);
  if (have) return have as T;
  const target = port as unknown as MidiLike;
  const sounding = new Set<string>();
  const send = (d: number[], ts?: number): void => {
    const data: ArrayLike<number> = d ?? [];
    if (!outputsHeld('midi') && !midiSuspect()) {
      if (ts === undefined) target.send(d); else target.send(d, ts);
      if (data.length) midiSentAt = typeof performance !== 'undefined' ? performance.now() : 0;
      for (const m of messages(data)) { if (m.on) sounding.add(m.on); else if (m.off) sounding.delete(m.off); }
      return;
    }
    const pass: number[] = [];
    let dropped = 0;
    for (const m of messages(data)) {
      if (m.off && sounding.has(m.off)) { pass.push(...m.bytes); sounding.delete(m.off); } else dropped++;
    }
    if (dropped) noteHeld('midi', dropped);
    if (!pass.length) return;
    try { if (ts === undefined) target.send(pass); else target.send(pass, ts); } catch { /* a held port never throws */ }
  };
  const proxy = new Proxy(port as unknown as object, {
    get(t, prop) {
      if (prop === 'send') return send;
      const v = Reflect.get(t, prop, t) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
  wrapped.set(port, proxy);
  proxies.add(proxy);
  return proxy as T;
}

// ---------- the frame clock: suspect after a freeze, the page's frame rate ----------

let monoMap: ((perfMs: number) => number | null) | null = null;
/** backupNative hands in its clock map (page perf ms → native mono s); the leaf imports nothing */
export function setMonoMap(fn: ((perfMs: number) => number | null) | null): void {
  monoMap = fn;
}

let lastFrame: number | null = null;
let suspect = false;
let suspectMono: number | null = null;
let suspectAt = 0;
const frames: number[] = [];

/** MIDI is suspect: a LIVE page thawed from a freeze, until a fresh beat confirms LIVE. */
export function midiSuspect(): boolean {
  return suspect;
}

/** tick.ts, first thing each frame (through backupHooks.frame): a frame gap over a second on a LIVE page makes MIDI suspect. */
export function noteFrame(nowPerf: number): void {
  if (lastFrame !== null && nowPerf - lastFrame > 1000 && backupOn() && role === 'live' && !suspect) {
    suspect = true;
    suspectAt = nowPerf;
    suspectMono = monoMap ? monoMap(nowPerf) : null;
  }
  lastFrame = nowPerf;
  frames.push(nowPerf);
  while (frames.length > 2 && frames[0] < nowPerf - 1000) frames.shift();
  if (frames.length > 240) frames.splice(0, frames.length - 240);
}

/** The page's frame rate over the last second (frames counted by noteFrame). */
export function pageHz(nowPerf = typeof performance !== 'undefined' ? performance.now() : 0): number {
  const recent = frames.filter((t) => t >= nowPerf - 1000);
  if (recent.length < 2) return lastFrame !== null && nowPerf - lastFrame < 1000 ? 1 : 0;
  const span = recent[recent.length - 1] - recent[0];
  return span > 0 ? Math.round(((recent.length - 1) * 1000) / span * 10) / 10 : 0;
}

/**
 * backupNative, each inbox beat: a beat that says LIVE and is newer than the freeze clears the suspicion (one queued
 * before it does not); a beat with another role clears it too (the holds apply then). Returns how long MIDI was suspect
 * when that was over 2 s (the LOG says so once), else null.
 */
export function confirmBeat(beat: { role: string; monoSec: number }, nowPerf = typeof performance !== 'undefined' ? performance.now() : 0): number | null {
  if (!suspect) return null;
  if (beat.role === 'live' && suspectMono !== null && !(beat.monoSec >= suspectMono)) return null;
  suspect = false;
  suspectMono = null;
  const ms = nowPerf - suspectAt;
  return ms > 2000 ? Math.round(ms) : null;
}

/** Tests: back to the boot script's word, nothing counted, no frames. */
export function resetBackupGateForTest(): void {
  booted = false;
  on = false; role = 'off'; epoch = 0; holds = { ...OPEN };
  heldDelta = { osc: 0, dmx: 0, midi: 0 };
  heldSinceRelease = { osc: 0, dmx: 0, midi: 0 };
  holdListeners.clear();
  midiSentAt = -Infinity;
  monoMap = null;
  lastFrame = null; suspect = false; suspectMono = null; suspectAt = 0; frames.length = 0;
}

export type { PageHolds };
