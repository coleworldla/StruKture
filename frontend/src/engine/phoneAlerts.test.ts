/**
 * PHONE ALERTS [0.44.0]: off until switched on; what raises each kind; the fixed short texts with nothing of the show in
 * them; once a minute per kind and 30 an hour; every send a LOG line; the test alert.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ALERT_TEXT, alertAllowed, newAlertTopic, readPhoneAlertPrefs, TOPIC_RE, type AlertKind } from './webRemoteProtocol';
import { resetPhoneAlertsForTest, sendPhoneAlert, startPhoneAlerts } from './phoneAlerts';
import { setPhoneAlertPrefs } from '@/persist/prefs';
import { useShowCheck } from './showCheckStore';
import { useBackup } from './backupStore';
import { useTimecode } from './timecode';
import { clearLog, logEntries } from '@/log/log';
import { useTransport } from './clock';

let sent: Record<string, unknown>[] = [];
let answer: { ok: boolean; status: number; error?: string } = { ok: true, status: 200 };

function installHost(): void {
  window.__JUCE__ = {
    backend: {
      emitEvent: () => undefined,
      addEventListener: () => undefined,
      invoke: (name: string, args: unknown[]) => { if (name === 'phoneAlert') { sent.push(args[0] as Record<string, unknown>); return answer; } return null; },
    },
  } as unknown as typeof window.__JUCE__;
}

const lines = () => logEntries().map((e) => `${e.level} ${e.src}: ${e.msg}`);
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  resetPhoneAlertsForTest();
  sent = [];
  answer = { ok: true, status: 200 };
  installHost();
  setPhoneAlertPrefs({ on: true, server: 'https://ntfy.sh', topic: 'strukture-abcdefghjkmn', token: '', showCheck: true, backup: true, tcIn: true, tcOut: true });
  clearLog();
});
afterEach(() => { resetPhoneAlertsForTest(); delete (window as { __JUCE__?: unknown }).__JUCE__; });

describe('the settings and the texts', () => {
  it('off by default, ntfy.sh, no topic; a bad server or topic falls back', () => {
    expect(readPhoneAlertPrefs(undefined)).toEqual({ on: false, server: 'https://ntfy.sh', topic: '', token: '', showCheck: true, backup: true, tcIn: false, tcOut: false });
    expect(readPhoneAlertPrefs({ server: 'ftp://x', topic: 'a b', token: 'tk 1' })).toMatchObject({ server: 'https://ntfy.sh', topic: '', token: '' });
    expect(readPhoneAlertPrefs({ server: 'https://push.example.org/', topic: 'my_topic-1' })).toMatchObject({ server: 'https://push.example.org', topic: 'my_topic-1' });
  });
  it('MAKE TOPIC: long and random', () => {
    const a = newAlertTopic(), b = newAlertTopic();
    expect(a).toMatch(/^strukture-[a-z2-9]{12}$/);
    expect(TOPIC_RE.test(a)).toBe(true);
    expect(a).not.toBe(b);
  });
  it('the texts are short and fixed: no placeholder, nothing of the show', () => {
    for (const [kind, t] of Object.entries(ALERT_TEXT)) {
      expect([kind, t.title.length <= 80 && t.message.length <= 240]).toEqual([kind, true]);
      expect(t.title + t.message).not.toMatch(/[{}$]|undefined/);
      expect(t.priority).toBeGreaterThanOrEqual(1);
      expect(t.priority).toBeLessThanOrEqual(5);
    }
  });
  it('once a minute per kind, 30 an hour, the test whenever the hour has room', () => {
    const last: Partial<Record<AlertKind, number>> = { backup: 1000 };
    expect(alertAllowed('backup', 30_000, last, [1000])).toBe(false);
    expect(alertAllowed('backup', 61_001, last, [1000])).toBe(true);
    expect(alertAllowed('tcIn', 30_000, last, [1000])).toBe(true);
    const hour = Array.from({ length: 30 }, (_, i) => 100_000 + i);
    expect(alertAllowed('tcIn', 200_000, {}, hour)).toBe(false);
    expect(alertAllowed('test', 200_000, { test: 199_999 }, [])).toBe(true);
    expect(alertAllowed('tcIn', 100_000 + 3_600_001, {}, hour)).toBe(true);
  });
});

describe('sending', () => {
  it('to the server and topic set, the fixed text, a LOG line', async () => {
    expect(await sendPhoneAlert('backup', 1_000_000)).toBe(true);
    expect(sent).toEqual([{ server: 'https://ntfy.sh', topic: 'strukture-abcdefghjkmn', token: '', ...ALERT_TEXT.backup }]);
    expect(lines().at(-1)).toBe(`info remote: PHONE ALERT sent — BACKUP: ${ALERT_TEXT.backup.message}`);
  });
  it('off, or the kind unticked: nothing goes', async () => {
    setPhoneAlertPrefs({ on: false });
    expect(await sendPhoneAlert('backup', 1_000_000)).toBe(false);
    setPhoneAlertPrefs({ on: true, backup: false });
    expect(await sendPhoneAlert('backup', 1_000_000)).toBe(false);
    expect(sent).toEqual([]);
  });
  it('the same kind again within a minute is dropped', async () => {
    expect(await sendPhoneAlert('tcIn', 1_000_000)).toBe(true);
    expect(await sendPhoneAlert('tcIn', 1_030_000)).toBe(false);
    expect(await sendPhoneAlert('tcIn', 1_061_000)).toBe(true);
    expect(sent).toHaveLength(2);
  });
  it('a refusal by the server is a warning naming the status', async () => {
    answer = { ok: false, status: 403 };
    expect(await sendPhoneAlert('showCheck', 1_000_000)).toBe(false);
    expect(lines().at(-1)).toBe('warn remote: PHONE ALERT not sent — SHOW CHECK · the server answered 403 — check the access token');
  });
  it('SEND TEST goes with alerts off, and says what is missing without a topic', async () => {
    setPhoneAlertPrefs({ on: false });
    expect(await sendPhoneAlert('test', 1_000_000)).toBe(true);
    setPhoneAlertPrefs({ topic: '' });
    expect(await sendPhoneAlert('test', 2_000_000)).toBe(false);
    expect(lines().at(-1)).toBe('warn remote: PHONE ALERTS — type a topic first (or MAKE TOPIC), then subscribe to it in the ntfy app');
  });
});

describe('what raises one', () => {
  it('SHOW CHECK going NOT READY — not its first verdict', async () => {
    useShowCheck.setState({ chip: null });
    startPhoneAlerts();
    useShowCheck.setState({ chip: { verdict: 'NOT READY', problems: 1, warnings: 0, acknowledged: 0, notChecked: 0, top: [] } });
    await flush();
    expect(sent).toHaveLength(0);
    useShowCheck.setState({ chip: { verdict: 'OK', problems: 0, warnings: 0, acknowledged: 0, notChecked: 0, top: [] } });
    useShowCheck.setState({ chip: { verdict: 'NOT READY', problems: 2, warnings: 0, acknowledged: 0, notChecked: 0, top: ['Song "Secret Title" has no audio'] } });
    await flush();
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(sent)).not.toContain('Secret Title');
  });

  it('BACKUP: this computer takes over, or the other goes quiet', async () => {
    useBackup.setState({ enabled: true, role: 'standby', watch: 'ok' });
    startPhoneAlerts();
    useBackup.setState({ role: 'live' });
    await flush();
    expect(sent.map((s) => s.title)).toEqual([ALERT_TEXT.backup.title]);
    resetPhoneAlertsForTest();
    sent = [];
    useBackup.setState({ enabled: true, role: 'live', watch: 'ok' });
    startPhoneAlerts();
    useBackup.setState({ watch: 'quiet' });
    await flush();
    expect(sent).toHaveLength(1);
  });

  it('timecode in: lock lost while the show plays — not a source that stopped, not while paused (MTC freewheels when it stops)', async () => {
    const st = (locked: boolean, sourceState: string) => ({ inputLocked: locked, sourceState, timecode: '01:00:00:00', currentSec: 0, generatorRunning: false });
    useTransport.setState({ playing: true });
    useTimecode.setState({ native: [st(true, 'running')] });
    startPhoneAlerts();
    useTimecode.setState({ native: [st(false, 'stopped')] });
    await flush();
    expect(sent).toHaveLength(0);
    useTransport.setState({ playing: false });
    useTimecode.setState({ native: [st(true, 'running')] });
    useTimecode.setState({ native: [st(false, 'freewheel')] });
    await flush();
    expect(sent).toHaveLength(0);
    useTransport.setState({ playing: true });
    useTimecode.setState({ native: [st(true, 'running')] });
    useTimecode.setState({ native: [st(false, 'freewheel')] });
    await flush();
    expect(sent.map((s) => s.title)).toEqual([ALERT_TEXT.tcIn.title]);
    useTransport.setState({ playing: false });
  });
});
