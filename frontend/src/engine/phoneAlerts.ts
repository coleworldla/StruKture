/**
 * PHONE ALERTS [0.44.0] (Settings › WEB REMOTE › PHONE ALERTS) — a short push to the user's phone through ntfy when
 * something on the show computer needs a person: SHOW CHECK turns NOT READY, BACKUP changes hands or the other computer
 * goes quiet, incoming timecode is lost, a timecode output falls out of sync.
 *
 * Off until switched on, and only to the server and topic the user set. The texts are fixed (ALERT_TEXT): no song, cue,
 * project or computer name leaves the show network. The same kind at most once a minute, 30 an hour; every alert sent or
 * failed is a LOG line under `remote`. The host sends it (phoneAlert) — a STANDBY too: it is the one with the news when
 * the LIVE computer goes quiet.
 */
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { usePrefs } from '@/persist/prefs';
import { log } from '@/log/log';
import { ALERT_TEXT, alertAllowed, TOPIC_RE, type AlertKind } from './webRemoteProtocol';
import { useShowCheck } from './showCheckStore';
import { useBackup } from './backupStore';
import { useTimecode } from './timecode';
import { useTcHealth } from './tcHealth';
import { useTransport } from './clock';

const last: Partial<Record<AlertKind, number>> = {};
let sent: number[] = [];

const KIND_NAME: Record<AlertKind, string> = { showCheck: 'SHOW CHECK', backup: 'BACKUP', tcIn: 'TIMECODE', tcOut: 'TIMECODE OUT', test: 'TEST' };

/** Send one alert now if the settings allow it. Resolves true when the server took it. */
export async function sendPhoneAlert(kind: AlertKind, at = Date.now()): Promise<boolean> {
  const p = usePrefs.getState().phoneAlerts;
  if (kind !== 'test' && (!p.on || !p[kind])) return false;
  if (!TOPIC_RE.test(p.topic)) {
    if (kind === 'test') log('warn', 'remote', 'PHONE ALERTS — type a topic first (or MAKE TOPIC), then subscribe to it in the ntfy app');
    return false;
  }
  if (!isNative() || !hasNativeFunction('phoneAlert')) {
    if (kind === 'test') log('warn', 'remote', 'PHONE ALERTS are sent by the desktop app');
    return false;
  }
  if (!alertAllowed(kind, at, last, sent)) {
    if (kind === 'test') log('warn', 'remote', 'PHONE ALERTS — 30 alerts this hour already; the next go when the hour has room');
    return false;
  }
  last[kind] = at;
  sent = [...sent.filter((t) => at - t < 3_600_000), at];
  const text = ALERT_TEXT[kind];
  try {
    const r = await invoke<{ ok?: boolean; status?: number; error?: string }>('phoneAlert', [{ server: p.server, topic: p.topic, token: p.token, ...text }]);
    if (r?.ok) { log('info', 'remote', `PHONE ALERT sent — ${KIND_NAME[kind]}: ${text.message}`); return true; }
    const why = r?.error || (r?.status ? `the server answered ${r.status}${r.status === 401 || r.status === 403 ? ' — check the access token' : ''}` : 'no answer');
    log('warn', 'remote', `PHONE ALERT not sent — ${KIND_NAME[kind]} · ${why}`);
  } catch (e) {
    log('warn', 'remote', `PHONE ALERT not sent — ${KIND_NAME[kind]} · ${(e as Error).message}`);
  }
  return false;
}

// ---------- what raises one ----------

let started = false;
const unsubs: (() => void)[] = [];

/** App start: watch the chips and clocks. Nothing is sent unless PHONE ALERTS is on and the kind is ticked. */
export function startPhoneAlerts(): void {
  if (started) return;
  started = true;

  // SHOW CHECK: OK or NEEDS ATTENTION → NOT READY (the first check after opening a project is not a change)
  let verdict = useShowCheck.getState().chip?.verdict ?? null;
  unsubs.push(useShowCheck.subscribe((s) => {
    const v = s.chip?.verdict ?? null;
    if (v === verdict) return;
    const was = verdict;
    verdict = v;
    if (v === 'NOT READY' && (was === 'OK' || was === 'NEEDS ATTENTION')) void sendPhoneAlert('showCheck');
  }));

  // BACKUP: this computer went LIVE or STANDBY after being the other, or the other computer went quiet
  let role = useBackup.getState().role;
  let watch = useBackup.getState().watch;
  unsubs.push(useBackup.subscribe((s) => {
    const changedHands = (role === 'standby' && s.role === 'live') || (role === 'live' && s.role === 'standby');
    const quiet = s.watch === 'quiet' && watch !== 'quiet';
    role = s.role;
    watch = s.watch;
    if (s.enabled && (changedHands || quiet)) void sendPhoneAlert('backup');
  }));

  // incoming timecode: a locked input that loses lock while the show plays. MTC and Art-Net cannot tell a source that
  // stopped from one that was cut (both freewheel, then go offline), so a lock lost while paused never alerts, and a
  // source stopped mid-song does — said in the guide
  let locked = useTimecode.getState().native.some((n) => n?.inputLocked);
  unsubs.push(useTimecode.subscribe((s) => {
    const now = s.native.some((n) => n?.inputLocked);
    const stopped = s.native.some((n) => n?.sourceState === 'stopped');
    if (locked && !now && !stopped && useTransport.getState().playing) void sendPhoneAlert('tcIn');
    locked = now;
  }));

  // TIMECODE OUT: an output's IN SYNC dot turns bad
  const badNow = () => Object.values(useTcHealth.getState().outputs).filter((o) => o.on && o.sync.state === 'bad').map((o) => o.id).join(',');
  let bad = badNow();
  unsubs.push(useTcHealth.subscribe(() => {
    const b = badNow();
    if (b && b !== bad && b.split(',').some((id) => !bad.split(',').includes(id))) void sendPhoneAlert('tcOut');
    bad = b;
  }));
}

export function resetPhoneAlertsForTest(): void {
  for (const u of unsubs.splice(0)) u();
  started = false;
  sent = [];
  for (const k of Object.keys(last) as AlertKind[]) delete last[k];
}
