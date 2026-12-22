/**
 * Activity / error log. Ring buffer of 500 entries, levels info|warn|error with
 * a scope (`transport, analysis, notes, routing, midi, settings, cues,
 * keyframes, layout, …`). DOM updates are throttled (40 ms) like the prototype.
 */
import { create } from 'zustand';
import { diagLog } from '@/bridge/juce';

export type LogLevel = 'info' | 'warn' | 'error';

export interface LogEntry {
  id: number;
  t: Date;
  /** song position (s) when logged */
  pos: number;
  level: LogLevel;
  src: string;
  msg: string;
  detail: string;
}

interface LogState {
  entries: LogEntry[];
  errCount: number;
  rev: number;
}

export const useLog = create<LogState>(() => ({ entries: [], errCount: 0, rev: 0 }));

const MAX = 500;
let nextId = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let posProvider: () => number = () => 0;
const buffer: LogEntry[] = [];
let errCount = 0;

/** The engine installs this so entries carry the song position. */
export function setLogPositionProvider(fn: () => number): void {
  posProvider = fn;
}

// ---------- persistence (README: log survives a restart; device-local) ----------
const PERSIST_MAX = 300;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persist() {
  persistTimer = null;
  try {
    const keep = buffer.slice(-PERSIST_MAX).map((e) => ({ t: e.t.toISOString(), pos: e.pos, level: e.level, src: e.src, msg: e.msg, detail: e.detail }));
    localStorage.setItem('strukture-log-v1', JSON.stringify(keep));
  } catch { /* quota / private mode */ }
}

/** Load the previous session's entries (once, at boot) ahead of this session's. */
export function restoreLog(): number {
  if (buffer.length) return 0;
  try {
    const raw = localStorage.getItem('strukture-log-v1');
    if (!raw) return 0;
    const arr = JSON.parse(raw) as { t: string; pos: number; level: LogLevel; src: string; msg: string; detail: string }[];
    if (!Array.isArray(arr)) return 0;
    for (const e of arr.slice(-PERSIST_MAX)) buffer.push({ id: ++nextId, t: new Date(e.t), pos: Number(e.pos) || 0, level: e.level, src: String(e.src), msg: String(e.msg), detail: String(e.detail || '') });
    if (buffer.length) buffer.push({ id: ++nextId, t: new Date(), pos: 0, level: 'info', src: 'log', msg: `— restored ${arr.length} entries from the previous session —`, detail: '' });
    if (!flushTimer) flushTimer = setTimeout(flush, 40);
    return arr.length;
  } catch {
    return 0;
  }
}

function flush() {
  flushTimer = null;
  useLog.setState({ entries: [...buffer], errCount, rev: useLog.getState().rev + 1 });
  if (!persistTimer) persistTimer = setTimeout(persist, 1500);
}

export function log(level: LogLevel, src: string, msg: unknown, detail?: unknown): void {
  let pos = 0;
  try { pos = posProvider(); } catch { /* ignore */ }
  buffer.push({ id: ++nextId, t: new Date(), pos, level, src, msg: String(msg), detail: detail ? String(detail).slice(0, 600) : '' });
  if (buffer.length > MAX) buffer.shift();
  if (level === 'error') errCount += 1;
  if (level !== 'info') diagLog(`[${level}] ${src} · ${String(msg)}`);
  if (!flushTimer) flushTimer = setTimeout(flush, 40);
}

let repeatKey = '', repeatId = 0, repeatN = 0, repeatAt = 0;
/**
 * A line that may come again and again (a model polling a read tool): the same `key` straight after itself within 10 s
 * updates that last line — newest text, ×N, the time of the latest — instead of adding one.
 */
export function logRepeat(level: LogLevel, src: string, key: string, msg: string, detail?: unknown): void {
  const last = buffer[buffer.length - 1];
  const at = Date.now();
  if (last && last.id === repeatId && key === repeatKey && at - repeatAt < 10000) {
    repeatN += 1; repeatAt = at;
    last.msg = `${msg} ×${repeatN}`; last.t = new Date(); last.detail = detail ? String(detail).slice(0, 600) : '';
    if (!flushTimer) flushTimer = setTimeout(flush, 40);
    return;
  }
  log(level, src, msg, detail);
  repeatKey = key; repeatId = buffer[buffer.length - 1]?.id ?? 0; repeatN = 1; repeatAt = at;
}

/** A polled line stays one line while it is updated at least this often (ms) [0.41.0]. */
export const POLL_HOLD_MS = 60000;
const POLL_MAX_KEYS = 200;
/** each logPoll key's line: which entry it is, how many calls it counts, when it was last updated and at what level */
const pollLines = new Map<string, { id: number; n: number; at: number; level: LogLevel }>();

/**
 * A line for a model polling a read [0.41.0]: one line per `key`, updated where it stands — the newest text and detail,
 * ×N, the latest time — even with other lines after it (two reads polled in turn stay two lines, not a new pair a call).
 * A new line once the old one left the buffer or went POLL_HOLD_MS without an update, or at another level (a read that
 * starts failing is a warning of its own). Keys unused for POLL_HOLD_MS are dropped once there are more than 200.
 */
export function logPoll(level: LogLevel, src: string, key: string, msg: string, detail?: unknown): void {
  const at = Date.now();
  const p = pollLines.get(key);
  if (p && p.level === level && at - p.at < POLL_HOLD_MS && buffer.length) {
    // ids in the buffer run on without gaps (entries leave only from the front, clearLog empties it)
    const entry = buffer[p.id - buffer[0].id];
    if (entry && entry.id === p.id) {
      p.n += 1; p.at = at;
      entry.msg = `${msg} ×${p.n}`; entry.t = new Date(); entry.detail = detail ? String(detail).slice(0, 600) : '';
      if (!flushTimer) flushTimer = setTimeout(flush, 40);
      return;
    }
  }
  log(level, src, msg, detail);
  pollLines.set(key, { id: buffer[buffer.length - 1]?.id ?? 0, n: 1, at, level });
  if (pollLines.size > POLL_MAX_KEYS) for (const [k, l] of pollLines) if (at - l.at >= POLL_HOLD_MS) pollLines.delete(k);
}

/** each logOnce key's lines by text: held while the state lasts, when and as which entry it was last shown */
const onceLines = new Map<string, Map<string, { held: boolean; at: number; id: number }>>();
/**
 * A line for a state that lasts (a destination that keeps failing): each distinct `msg` is logged once per `key` until
 * clearLogOnce(key) says the state is over. Back within 10 s of its last showing, the same line only adds ×N to itself
 * while it is still the newest line, and is otherwise left out, so a state that flaps never floods the LOG.
 * Returns whether a line was added.
 */
export function logOnce(level: LogLevel, src: string, key: string, msg: string, detail?: unknown): boolean {
  let lines = onceLines.get(key);
  if (!lines) onceLines.set(key, (lines = new Map()));
  const was = lines.get(msg);
  if (was?.held) return false;
  const at = Date.now();
  const repeat = `once ${key}\n${msg}`;
  if (was && at - was.at < 10000) {
    was.held = true;
    if (buffer[buffer.length - 1]?.id === was.id) { logRepeat(level, src, repeat, msg, detail); was.at = at; }
    return false;
  }
  logRepeat(level, src, repeat, msg, detail);
  lines.set(msg, { held: true, at, id: buffer[buffer.length - 1]?.id ?? 0 });
  return true;
}

/** The state logOnce(key, …) reported is over: its lines are logged again when it comes back. */
export function clearLogOnce(key: string): void {
  const lines = onceLines.get(key);
  if (!lines) return;
  const at = Date.now();
  for (const [msg, l] of lines) {
    if (at - l.at >= 10000) lines.delete(msg);
    else l.held = false;
  }
  if (!lines.size) onceLines.delete(key);
}

export function clearLog(): void {
  buffer.length = 0;
  errCount = 0;
  onceLines.clear();                                      // a state that still holds shows again in the cleared LOG
  pollLines.clear();
  try { localStorage.removeItem('strukture-log-v1'); } catch { /* ignore */ }
  log('info', 'log', 'cleared');
}

export function logEntries(): LogEntry[] {
  return buffer;
}

export function exportLogText(): string {
  return buffer
    .map((e) => `${e.t.toISOString()}\t${e.level.toUpperCase()}\t${e.src}\t${e.msg}${e.detail ? '\n\t' + e.detail.replace(/\n/g, '\n\t') : ''}`)
    .join('\n');
}

let hooksInstalled = false;
let inLog = false;

/** Chromium's notice that ResizeObserver held sizes back to the next frame ("… loop completed with undelivered
 *  notifications.", "… loop limit exceeded" before it): reported as a window error, though nothing threw */
export function isResizeObserverLoop(message: unknown): boolean {
  return /^ResizeObserver loop\b/.test(String(message ?? ''));
}

/** An error of the page: the same one again (a part of the frame loop that fails, sixty times a second) counts on its own line [0.64.0]. */
function hooked(level: LogLevel, src: string, msg: string, detail?: unknown): void {
  logPoll(level, src, `hook ${src}\n${msg}`, msg, detail);
}

/** Route window errors, unhandled rejections and console.error/warn into the log. */
export function installLogHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  window.addEventListener('error', (e) => {
    // the browser's "ResizeObserver loop …" notice is no error: nothing threw, and the sizes it held back arrive on the next
    // frame. It does mean some panel's drawing changes its own size, so it stays in the LOG as a warning [0.59.1]
    if (isResizeObserverLoop(e.message)) { logRepeat('warn', 'layout', 'ro-loop', 'a panel resized itself while it was being drawn (ResizeObserver loop) — nothing is lost', e.message); return; }
    hooked('error', 'runtime', e.message || 'Uncaught error', (e.error && e.error.stack) || (e.filename ? `${e.filename}:${e.lineno}` : ''));
  });
  window.addEventListener('unhandledrejection', (e) => {
    const r = e.reason as { message?: string; stack?: string } | undefined;
    hooked('error', 'promise', (r && r.message) || String(r), r && r.stack);
  });
  const origError = console.error.bind(console);
  const origWarn = console.warn.bind(console);
  console.error = (...a: unknown[]) => {
    origError(...a);
    if (inLog) return;
    inLog = true;
    try { hooked('error', 'console', a.map((x) => (x && (x as Error).message) || String(x)).join(' '), (a[0] as Error | undefined)?.stack); } finally { inLog = false; }
  };
  console.warn = (...a: unknown[]) => {
    origWarn(...a);
    if (inLog) return;
    inLog = true;
    try { hooked('warn', 'console', a.map(String).join(' ')); } finally { inLog = false; }
  };
}
