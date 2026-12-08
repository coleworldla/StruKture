/**
 * WEB REMOTE [0.44.0] — the pure pieces: the port rule, which phone buttons exist and what each may send, PHONE ALERTS'
 * texts and pace. No stores, no natives (webRemote.ts and phoneAlerts.ts run them).
 */
import { unrealPortProblem } from './unrealProtocol';

// this computer's settings and how they are read back live in persist/remotePrefs.ts (prefs.ts reads them, and may import
// nothing of the engine); re-exported here for the rest of the remote
export {
  NTFY_DEFAULT_SERVER, TOPIC_RE, WEB_REMOTE_DEFAULT_PORT, readPhoneAlertPrefs, readWebRemotePrefs,
  type PhoneAlertPrefs, type RemoteAccess, type WebRemotePrefs,
} from '@/persist/remotePrefs';

/** Why the remote cannot use a port, said after `port <n> not taken: ` — '' when it is fine. */
export function webRemotePortProblem(port: number): string {
  const other = unrealPortProblem(port);
  if (other && !other.startsWith('the WEB REMOTE')) return other;
  if (port === 47930) return 'the UNREAL BRIDGE uses 47930';
  return '';
}

/** 32 random bytes as 64 hex: the secret the phones' tokens are signed with. */
export function newRemoteSecret(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

// ---------- what a phone may ask ----------

/** A phone's call as the MCP layer runs it, or why it is refused. */
export type RemoteCall = { tool: string; args: Record<string, unknown> } | { refused: string };

/**
 * The phone's buttons and nothing else: PLAY / PAUSE / STOP, a jump to a section or cue (seek), a song from the set list,
 * BLACKOUT and PANIC. Every one is an MCP write, so the LOG has it and a STANDBY refuses it. Arguments are checked here
 * as well as by the tool: a phone never reaches a tool or an argument the page does not expect.
 */
export function remoteCall(tool: unknown, args: unknown): RemoteCall {
  const a = args && typeof args === 'object' && !Array.isArray(args) ? args as Record<string, unknown> : {};
  const keys = Object.keys(a);
  const only = (allowed: string[]) => keys.every((k) => allowed.includes(k));
  switch (tool) {
    case 'transport': {
      if (a.action === 'play' || a.action === 'pause' || a.action === 'stop') return only(['action']) ? { tool, args: { action: a.action } } : { refused: 'unexpected arguments' };
      if (a.action === 'seek') {
        if (!only(['action', 't']) || typeof a.t !== 'number' || !Number.isFinite(a.t) || a.t < 0 || a.t > 24 * 3600) return { refused: 'seek needs t, seconds from 0' };
        return { tool, args: { action: 'seek', t: a.t } };
      }
      return { refused: 'transport takes play, pause, stop or seek' };
    }
    case 'activate_song':
      if (!only(['song']) || typeof a.song !== 'string' || !a.song || a.song.length > 128) return { refused: 'activate_song needs a song id' };
      return { tool, args: { song: a.song } };
    case 'perform':
      if (a.action === 'panic' && only(['action'])) return { tool, args: { action: 'panic' } };
      if (a.action === 'blackout' && only(['action', 'on']) && typeof a.on === 'boolean') return { tool, args: { action: 'blackout', on: a.on } };
      return { refused: 'perform takes blackout (on: true or false) or panic' };
    default:
      return { refused: `the phone page has no ${typeof tool === 'string' ? tool.slice(0, 40) : 'such'} button` };
  }
}

// ---------- PHONE ALERTS ----------

export type AlertKind = 'showCheck' | 'backup' | 'tcIn' | 'tcOut' | 'test';

/** A topic nobody guesses: strukture- and 12 random letters and digits. */
export function newAlertTopic(): string {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return 'strukture-' + Array.from(b, (x) => abc[x % abc.length]).join('');
}

/**
 * What each alert says. Short, fixed, and never the show's content — no song, cue, project or computer name — since the
 * text goes through a server outside the show network.
 */
export const ALERT_TEXT: Record<AlertKind, { title: string; message: string; priority: number }> = {
  showCheck: { title: 'StruKture — SHOW CHECK', message: 'The show is NOT READY — open SHOW CHECK on the show computer.', priority: 4 },
  backup: { title: 'StruKture — BACKUP', message: 'BACKUP changed hands — the other computer is LIVE now, or one went quiet. Check the BACKUP chip.', priority: 5 },
  tcIn: { title: 'StruKture — TIMECODE', message: 'Incoming timecode was lost — the show clock stopped following.', priority: 4 },
  tcOut: { title: 'StruKture — TIMECODE OUT', message: 'A timecode output fell out of sync or lost its device.', priority: 4 },
  test: { title: 'StruKture — test', message: 'Phone alerts work — this is the test from Settings › WEB REMOTE.', priority: 3 },
};

/** The same kind at most once a minute; all kinds together at most 30 an hour. */
export const ALERT_KIND_GAP_MS = 60_000;
export const ALERT_HOUR_LIMIT = 30;

/** Whether an alert may go now, given when each kind last went and when the last hour's went. */
export function alertAllowed(kind: AlertKind, at: number, last: Partial<Record<AlertKind, number>>, sent: readonly number[]): boolean {
  if (kind !== 'test' && last[kind] !== undefined && at - last[kind]! < ALERT_KIND_GAP_MS) return false;
  return sent.filter((t) => at - t < 3_600_000).length < ALERT_HOUR_LIMIT;
}
