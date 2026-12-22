import { secondsToBeat, gridBarBeatAt } from './tempoMap';
/**
 * PERFORM helpers: bars-until-next-section, phrase number, last event text,
 * plus PANIC (stop + zero every output) and BLACKOUT (hold outputs at zero)
 * from the README's show view.
 */
import { create } from 'zustand';
import { E } from './state';
import type { Analysis } from './analysis';
import { pause, useTransport } from './clock';
import { fmt } from '@/time/smpte';
import { log, logRepeat } from '@/log/log';
import { isStandbyNow } from './backupGate';

/**
 * BACKUP [0.43.0]: BLACKOUT and PANIC belong to the LIVE computer. On a STANDBY they do nothing but say so (once, then ×N):
 * the STANDBY's BLACKOUT follows the LIVE computer's (backupLive), and every output it has is held anyway.
 */
function standbyRefused(): boolean {
  if (!isStandbyNow()) return false;
  logRepeat('info', 'perform', 'standby', 'STANDBY — BLACKOUT and PANIC are the LIVE computer\'s; this one sends nothing');
  return true;
}

interface PerformState { blackout: boolean }
export const usePerform = create<PerformState>(() => ({ blackout: false }));

export function songMeta(A: Analysis | null, ready: boolean): string {
  return ready && A ? `WAV · ${fmt(A.dur).slice(0, -3)} · ${A.bpm} BPM` : 'analyzing…';
}

/** Bars left in the current section ('—' in the last one). */
export function nextInBars(A: Analysis, si: number, t: number): string {
  const sec = A.sections[si];
  if (!sec) return '—';
  return si < A.sections.length - 1 ? String(Math.max(0, Math.ceil((secondsToBeat(A, sec.end) - secondsToBeat(A, t)) / 4))) : '—';
}

export function phraseNumber(A: Analysis, t: number): number {
  const beatsIn = Math.max(0, gridBarBeatAt(A, t));
  return Math.floor((beatsIn + 1e-9) / 32) + 1;
}

export function lastEventText(A: Analysis, t: number): string | null {
  let last: Analysis['allEvents'][number] | null = null;
  for (const e of A.allEvents) { if (e.t <= t) last = e; else break; }
  return last ? `${last.kind} · ${fmt(last.t)} · i=${last.intensity.toFixed(2)}` : null;
}

export function isBlackout(): boolean {
  return usePerform.getState().blackout;
}

export function toggleBlackout(): void {
  if (standbyRefused()) return;
  const on = !usePerform.getState().blackout;
  usePerform.setState({ blackout: on });
  log(on ? 'warn' : 'info', 'perform', on ? 'BLACKOUT · all outputs held at zero' : 'blackout released');
}

/**
 * PANIC's "send zeros" step. `var` without an initializer, not `let`: routing.ts installs it at module load
 * through an import cycle, and when perform.ts is the cycle's entry routing.ts's body runs before this one —
 * a `let` would still be in its temporal dead zone and throw at boot (an initializer would wipe the hook).
 */
// eslint-disable-next-line no-var
var panicHook: (() => void) | undefined;
// Additional integrations join PANIC without replacing routing's existing hook.
// eslint-disable-next-line no-var
var panicListeners: Set<() => void> | undefined;
export function onPanic(fn: () => void): () => void {
  const listeners = panicListeners ?? (panicListeners = new Set());
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
/** Routing installs the "send zeros + all notes off" step. */
export function setPanicHook(fn: () => void): void { panicHook = fn; }
// eslint-disable-next-line no-var
var streamingHook: (() => string) | undefined;
/** Routing says what makes it stream with the transport stopped ("a DJ deck still streams"), '' for nothing. */
export function setStreamingHook(fn: () => string): void { streamingHook = fn; }

/**
 * PANIC: stop the transport, zero every route and silence MIDI. A deck, a live input or a plugin that still feeds ROUTING
 * would write its values over the zeros in the next frame: BLACKOUT goes on and holds them [0.64.0].
 */
export function panic(): void {
  if (standbyRefused()) return;
  if (useTransport.getState().playing) pause();
  for (const fn of panicListeners ?? []) { try { fn(); } catch { /* every output gets its turn */ } }
  try { panicHook?.(); } catch { /* keep going */ }
  let why = '';
  try { why = isBlackout() ? '' : streamingHook?.() ?? ''; } catch { /* the zeros went out */ }
  if (why) usePerform.setState({ blackout: true });
  log('warn', 'perform', `PANIC · transport stopped · ${E.kfTracks.length} tracks + routes zeroed${why ? ` · BLACKOUT is on because ${why} — release it to send again` : ''}`);
}
