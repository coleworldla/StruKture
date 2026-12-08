/**
 * OSC send errors in the LOG. The native batch (WebBridge::oscBatch) answers with how many messages went out and the
 * batch's first error, and logs nothing itself: a failed send becomes a LOG line here. Each destination host:port gets
 * ONE warn line per distinct error, logged again only after that destination has sent fine since — never 'error', which
 * would raise the ERR pill on every network hiccup. The first error is one failure of the whole batch, so when a batch
 * went to several destinations the native per-destination send state (oscListSenders) says which of them failed and why.
 * A STANDBY computer (BACKUP [0.43.0]) sends nothing from here: the batch is counted as held and never reaches the host,
 * whose own hold (OutputGate G1) is the authority — a page that lags it can only send less.
 */
import { invoke } from '@/bridge/juce';
import { clearLogOnce, logOnce } from '@/log/log';
import { noteHeld, outputsHeld } from './backupGate';

interface Dest { host: string; port: number }
/** What oscBatch answers. */
export interface OscBatchResult { ok?: boolean; sent?: number; firstError?: string }
/** One native sender as oscListSenders lists it. `lastError` stays after the destination sends fine again; `lastErrorMs` is wall-clock ms. */
export interface OscSenderInfo { host: string; port: number; msgsSent: number; lastError: string; lastErrorMs: number }

/** oscListSenders at most this often while batches to several destinations keep failing. */
export const SENDERS_POLL_MS = 500;
/** How long before its batch an error still counts as that batch's (the page and the native side read the same wall clock). */
const CLOCK_SLACK_MS = 1000;
const BRIDGE_KEY = 'osc send bridge';
/** a failed batch to several destinations when the native side cannot say whose */
const UNKNOWN_KEY = 'osc send ?';

const destKey = (d: Dest) => `${d.host}:${d.port}`;
const logKey = (d: Dest) => `osc send ${destKey(d)}`;

/** Native send state that is not a failure: a hostname still being looked up, and the count of what was dropped meanwhile. */
export function isSendError(error: string | undefined): boolean {
  const e = (error ?? '').trim();
  return e !== '' && !e.startsWith('resolving host') && !e.includes(' packets were dropped while ');
}

function failed(d: Dest, error: string): void {
  logOnce('warn', 'osc', logKey(d), `OSC to ${destKey(d)} not sent — ${error}`);
}

function sentFine(d: Dest): void {
  clearLogOnce(logKey(d));
}

/** Send one batch natively; a destination it could not reach is a warn line in the LOG. */
export function sendOscBatch(packets: readonly Dest[]): void {
  if (outputsHeld('osc')) { noteHeld('osc', packets.length); return; }
  const at = Date.now();
  invoke<OscBatchResult>('oscBatch', [packets])
    .then((r) => noteBatch(packets, r?.firstError ?? '', at))
    .catch((e: unknown) => { logOnce('warn', 'osc', BRIDGE_KEY, `OSC not sent — ${e instanceof Error ? e.message : String(e)}`); });
}

function noteBatch(packets: readonly Dest[], firstError: string, at: number): void {
  clearLogOnce(BRIDGE_KEY);
  const dests = [...new Map(packets.map((p) => [destKey(p), { host: p.host, port: p.port }])).values()];
  if (!firstError) { const now = Date.now(); dests.forEach((d) => wentOut(d, now)); clearLogOnce(UNKNOWN_KEY); return; }   // every message went out
  if (dests.length === 1) { if (isSendError(firstError)) failed(dests[0], firstError); return; }
  ask(dests, firstError, at);
}

// ---------- which of several destinations failed ----------
// A batch that went out whole has the last word: its destinations leave the window still waiting to be asked about,
// the answer to one already being asked about leaves them out, and a native lastError (which stays after a destination
// sends fine again) from before that batch is over, not a failure.

const asked = new Map<string, Dest>();
/** when each destination last had a batch go out whole (the page's clock as its answer came, so after the native send) */
const fineAt = new Map<string, number>();
let askedSince = 0, askedError = '', listing = false, listedAt = -Infinity;
let timer: ReturnType<typeof setTimeout> | null = null;

function wentOut(d: Dest, now: number): void {
  fineAt.set(destKey(d), now);
  if (asked.delete(destKey(d)) && !asked.size) askedError = '';   // the waiting window holds nobody now
  sentFine(d);
}

/** Whether a batch to `d` went out whole at or after `t`. */
const wentOutSince = (d: Dest, t: number) => (fineAt.get(destKey(d)) ?? -Infinity) >= t;

function ask(dests: Dest[], firstError: string, at: number): void {
  if (!asked.size) askedSince = at;
  for (const d of dests) asked.set(destKey(d), d);
  if (isSendError(firstError)) askedError = firstError;
  poll();
}

function poll(): void {
  if (listing || timer || !asked.size) return;
  const wait = listedAt + SENDERS_POLL_MS - Date.now();
  if (wait > 0) { timer = setTimeout(() => { timer = null; poll(); }, wait); return; }
  const dests = [...asked.values()], since = askedSince, error = askedError, at = Date.now();
  asked.clear(); askedError = '';
  listing = true; listedAt = at;
  invoke<OscSenderInfo[]>('oscListSenders', [])
    .then((list) => attribute(dests, Array.isArray(list) ? list : [], since, at))
    .catch(() => {
      if (error && !dests.every((d) => wentOutSince(d, at))) logOnce('warn', 'osc', UNKNOWN_KEY, `OSC not sent to one of ${dests.length} destinations — ${error}`);
    })
    .finally(() => { listing = false; poll(); });
}

/** Each destination's own state since its batches went out (`since`, asked for at `at`): failed and why, sent fine, or no news yet. */
function attribute(dests: Dest[], list: OscSenderInfo[], since: number, at: number): void {
  const senders = new Map(list.map((s) => [destKey(s), s]));
  for (const d of dests) {
    if (wentOutSince(d, at)) continue;                                // went out whole while this was asked: that has the last word
    const s = senders.get(destKey(d));
    const error = s?.lastError ?? '';
    const fine = fineAt.get(destKey(d)) ?? -Infinity;
    if (!s) failed(d, `OSCSender.connect failed for ${destKey(d)}`);   // a sender that could not connect is not kept
    else if (error.startsWith('resolving host')) continue;            // nothing went out yet, nothing failed
    else if (error.startsWith('host not resolvable')) failed(d, error); // cleared when it resolves: still failing
    else if (isSendError(error) && s.lastErrorMs >= since - CLOCK_SLACK_MS && s.lastErrorMs > fine) failed(d, error);
    else sentFine(d);                                                 // no error since: what it was sent went out
  }
}

export function resetOscSendForTest(): void {
  asked.clear(); fineAt.clear();
  askedSince = 0; askedError = ''; listing = false; listedAt = -Infinity;
  if (timer) clearTimeout(timer);
  timer = null;
}
