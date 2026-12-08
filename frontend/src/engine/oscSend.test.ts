import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isSendError, resetOscSendForTest, sendOscBatch, SENDERS_POLL_MS, type OscBatchResult, type OscSenderInfo } from './oscSend';
import { setMappings, type Mapping } from './routing';
import { panic } from './perform';
import { sendTransport, setTransportSender } from './transportOut';
import { clearLog, log, logEntries } from '@/log/log';
import { defaultSettings, useSettings } from '@/settings/settings';

/**
 * OSC send errors reach the LOG: oscBatch's firstError was dropped by every caller and nothing native logs it. Now each
 * destination host:port is ONE warn line per distinct error until it sends fine again, and a batch to several
 * destinations is attributed by the native per-destination send state (oscListSenders).
 */
const native = vi.hoisted(() => ({
  batch: { ok: true, sent: 1 } as OscBatchResult,
  senders: (() => []) as () => OscSenderInfo[],
  reject: '',
  calls: [] as string[],
  /** while set, oscListSenders answers only once it settles: the native state being asked for */
  gate: null as Promise<void> | null,
}));
vi.mock('@/bridge/juce', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/bridge/juce')>(),
  isNative: () => true,
  invoke: async (name: string) => {
    native.calls.push(name);
    if (native.reject) throw new Error(native.reject);
    if (name === 'oscBatch') return native.batch;
    if (name === 'oscListSenders') { if (native.gate) await native.gate; return native.senders(); }
    return { ok: true };
  },
}));

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
const lines = () => logEntries().filter((e) => e.src === 'osc').map((e) => `${e.level} ${e.msg}`);
const listCalls = () => native.calls.filter((n) => n === 'oscListSenders').length;
const pkt = (host: string, port: number) => ({ host, port, address: '/strukture/x', args: [] });
const A = pkt('10.0.0.9', 7000), B = pkt('10.0.0.10', 8000);
const WRITE = 'DatagramSocket.write failed';
const sender = (p: { host: string; port: number }, lastError: string, lastErrorMs: number, msgsSent = 10): OscSenderInfo => ({ host: p.host, port: p.port, msgsSent, lastError, lastErrorMs });
const ok = () => { native.batch = { ok: true, sent: 1 }; };
const fail = (firstError = WRITE) => { native.batch = { ok: true, sent: 0, firstError }; };
const LINE_A = `warn OSC to 10.0.0.9:7000 not sent — ${WRITE}`, LINE_B = `warn OSC to 10.0.0.10:8000 not sent — ${WRITE}`;
/** Batches to A and B every 100 ms for `ms` while A cannot be reached; A's native lastError is each one's. */
const downA = async (ms: number, aErr: { at: number }) => {
  fail();
  for (let t = 0; t < ms; t += 100) { aErr.at = Date.now(); sendOscBatch([A, B]); await flush(); vi.advanceTimersByTime(100); }
};
const holdList = () => { let open = () => {}; native.gate = new Promise<void>((r) => { open = r; }); return () => { native.gate = null; open(); }; };

beforeEach(() => {
  vi.useFakeTimers();
  resetOscSendForTest();
  clearLog();
  native.calls.length = 0;
  native.reject = '';
  native.gate = null;
  native.senders = () => [];
  ok();
});
afterEach(() => { vi.useRealTimers(); });

describe('OSC send errors in the LOG', () => {
  it('a destination that keeps failing is ONE warn line, never an error (the ERR pill stays down)', async () => {
    fail();
    for (let i = 0; i < 60; i++) { sendOscBatch([A, A]); await flush(); vi.advanceTimersByTime(16); }
    expect(lines()).toEqual([`warn OSC to 10.0.0.9:7000 not sent — ${WRITE}`]);
    expect(logEntries().some((e) => e.level === 'error')).toBe(false);
    expect(listCalls()).toBe(0);                          // one destination: the batch's first error is its own
  });

  it('each distinct error of a destination is a line of its own, once', async () => {
    const unresolvable = 'host not resolvable: show-pc (packets are dropped until it is; retried every 30 s)';
    const show = pkt('show-pc', 9000);
    for (const e of [WRITE, unresolvable, WRITE, unresolvable]) { fail(e); sendOscBatch([show]); await flush(); }
    expect(lines()).toEqual([`warn OSC to show-pc:9000 not sent — ${WRITE}`, `warn OSC to show-pc:9000 not sent — ${unresolvable}`]);
  });

  it('sending fine again re-arms it; a flap within 10 s only counts on its line, or is left out behind another one', async () => {
    fail(); sendOscBatch([A]); await flush();
    ok(); sendOscBatch([A]); await flush();
    vi.advanceTimersByTime(1000);
    fail(); sendOscBatch([A]); await flush();             // back within 10 s and still the newest line: ×2 on it
    expect(lines()).toEqual([`warn OSC to 10.0.0.9:7000 not sent — ${WRITE} ×2`]);
    ok(); sendOscBatch([A]); await flush();
    log('info', 'transport', 'something else');
    fail(); sendOscBatch([A]); await flush();             // within 10 s behind another line: left out
    expect(lines()).toHaveLength(1);
    ok(); sendOscBatch([A]); await flush();
    vi.advanceTimersByTime(11000);
    fail(); sendOscBatch([A]); await flush();             // a new failure after it sent fine: logged again
    expect(lines()).toEqual([`warn OSC to 10.0.0.9:7000 not sent — ${WRITE} ×2`, `warn OSC to 10.0.0.9:7000 not sent — ${WRITE}`]);
  });

  it('a failure back within 10 s of the time on its line is ×N on it while that is the newest line, else left out; later a new line', async () => {
    const flap = async (ms: number) => { ok(); sendOscBatch([A]); await flush(); vi.advanceTimersByTime(ms); fail(); sendOscBatch([A]); await flush(); };
    fail(); sendOscBatch([A]); await flush();
    await flap(2000);                                     // 2 s on: ×2, and the line's time is now this failure's
    await flap(9000);                                     // 11 s after the line was written, 9 s after its time: ×3
    expect(lines()).toEqual([`${LINE_A} ×3`]);
    log('info', 'transport', 'something else');
    await flap(9000);                                     // 9 s after its time, behind another line: left out
    expect(lines()).toEqual([`${LINE_A} ×3`]);
    for (let i = 0; i < 5; i++) { sendOscBatch([A]); await flush(); }   // still failing, not sent fine since: nothing
    await flap(2000);                                     // 11 s after its time and sent fine since: a new line
    expect(lines()).toEqual([`${LINE_A} ×3`, LINE_A]);
  });

  it('a hostname still resolving, and the count dropped meanwhile, are not send errors', async () => {
    fail('resolving host stage-pc…');
    sendOscBatch([pkt('stage-pc', 9000)]); await flush();
    expect(lines()).toEqual([]);
    expect(isSendError('12 packets were dropped while stage-pc resolved')).toBe(false);
    expect(isSendError('resolving host stage-pc…')).toBe(false);
    expect(isSendError('')).toBe(false);
    expect(isSendError(WRITE)).toBe(true);
    expect(isSendError('OSCSender.connect failed for 10.0.0.9:7000')).toBe(true);
  });

  it('a batch to several destinations asks the native send state whose failures they were', async () => {
    const t = Date.now();
    const show = pkt('show-pc', 9000), stage = pkt('stage-pc', 9000), gone = pkt('10.0.0.99', 9000);
    const unresolvable = 'host not resolvable: show-pc (packets are dropped until it is; retried every 30 s)';
    native.senders = () => [
      sender(A, WRITE, t + 2),                            // failed in this batch
      sender(B, WRITE, t - 60000),                        // lastError is sticky: an old one, B sent fine
      sender(show, unresolvable, t - 20000, 0),           // still unresolved: failing, however old its time
      sender(stage, 'resolving host stage-pc…', t, 0),    // still resolving: no news
      // 10.0.0.99:9000 is not listed: a sender that cannot connect is not kept
    ];
    fail();
    sendOscBatch([A, B, show, stage, gone]); await flush();
    expect(listCalls()).toBe(1);
    expect(lines()).toEqual([
      `warn OSC to 10.0.0.9:7000 not sent — ${WRITE}`,
      `warn OSC to show-pc:9000 not sent — ${unresolvable}`,
      'warn OSC to 10.0.0.99:9000 not sent — OSCSender.connect failed for 10.0.0.99:9000',
    ]);
  });

  it('asks at most every 500 ms while batches keep failing, and re-arms a destination the state says sends fine', async () => {
    let bFails = true;
    native.senders = () => [sender(A, WRITE, Date.now()), sender(B, WRITE, bFails ? Date.now() : 0)];
    fail();
    for (let i = 0; i < 63; i++) { sendOscBatch([A, B]); await flush(); vi.advanceTimersByTime(16); }   // ~1 s at 60 Hz
    expect(listCalls()).toBeGreaterThanOrEqual(2);
    expect(listCalls()).toBeLessThanOrEqual(3);
    expect(lines()).toEqual([`warn OSC to 10.0.0.9:7000 not sent — ${WRITE}`, `warn OSC to 10.0.0.10:8000 not sent — ${WRITE}`]);
    bFails = false;                                       // A keeps failing, so no batch is error-free: B is cleared by its state
    vi.advanceTimersByTime(11000);
    sendOscBatch([A, B]); await flush();
    bFails = true;
    vi.advanceTimersByTime(SENDERS_POLL_MS);
    sendOscBatch([A, B]); await flush();
    expect(lines()).toEqual([
      `warn OSC to 10.0.0.9:7000 not sent — ${WRITE}`,
      `warn OSC to 10.0.0.10:8000 not sent — ${WRITE}`,
      `warn OSC to 10.0.0.10:8000 not sent — ${WRITE}`,
    ]);
  });

  it('a destination back while its window waits for the next ask gets no stale line from it, nor later from its lastError', async () => {
    const aErr = { at: 0 };
    let bErr = 0;
    native.senders = () => [sender(A, WRITE, aErr.at), sender(B, bErr ? WRITE : '', bErr)];
    await downA(30000, aErr);
    expect(lines()).toEqual([LINE_A]);
    aErr.at = Date.now(); sendOscBatch([A, B]); await flush();
    sendOscBatch([A, B]); await flush();                  // asked again within 500 ms: this window waits
    ok(); sendOscBatch([A, B]); await flush();            // A is back: the batch went out whole
    const asks = listCalls();
    vi.advanceTimersByTime(SENDERS_POLL_MS); await flush();
    expect(listCalls()).toBe(asks);                       // nobody left to ask about
    expect(lines()).toEqual([LINE_A]);
    fail();                                               // B goes down within the second; A's lastError from before it sent fine is still listed
    for (let i = 0; i < 20; i++) { bErr = Date.now(); sendOscBatch([A, B]); await flush(); vi.advanceTimersByTime(100); }
    expect(lines()).toEqual([LINE_A, LINE_B]);
  });

  it('a short outage over while its window waits is no ×2 on its line', async () => {
    const aErr = { at: 0 };
    native.senders = () => [sender(A, WRITE, aErr.at), sender(B, '', 0)];
    await downA(2000, aErr);
    aErr.at = Date.now(); sendOscBatch([A, B]); await flush();
    sendOscBatch([A, B]); await flush();                  // this window waits
    ok(); sendOscBatch([A, B]); await flush();
    vi.advanceTimersByTime(SENDERS_POLL_MS); await flush();
    expect(lines()).toEqual([LINE_A]);
  });

  it('a destination back while the native state is being asked for gets nothing from that answer, nor an unknown line', async () => {
    const aErr = { at: 0 };
    native.senders = () => [sender(A, WRITE, aErr.at), sender(B, '', 0)];
    await downA(11000, aErr);
    vi.advanceTimersByTime(2 * SENDERS_POLL_MS); await flush();
    expect(lines()).toEqual([LINE_A]);
    let open = holdList();
    aErr.at = Date.now(); sendOscBatch([A, B]); await flush();   // asked at once, the answer still on its way
    ok(); sendOscBatch([A, B]); await flush();            // A is back meanwhile
    open(); await flush();
    expect(lines()).toEqual([LINE_A]);

    const unknown = `warn OSC not sent to one of 2 destinations — ${WRITE}`;
    native.senders = () => { throw new Error('oscListSenders timed out'); };
    vi.advanceTimersByTime(2 * SENDERS_POLL_MS);
    fail(); sendOscBatch([A, B]); await flush();          // the native state cannot be had: whose failure it was is not known
    expect(lines()).toEqual([LINE_A, unknown]);
    vi.advanceTimersByTime(11000);
    open = holdList();
    sendOscBatch([A, B]); await flush();
    ok(); sendOscBatch([A, B]); await flush();            // both went out whole while it was asked
    open(); await flush();
    expect(lines()).toEqual([LINE_A, unknown]);
  });

  it('the bridge call failing is one warn line too', async () => {
    native.reject = 'oscBatch timed out';
    for (let i = 0; i < 5; i++) { sendOscBatch([A]); await flush(); }
    expect(lines()).toEqual(['warn OSC not sent — oscBatch timed out']);
  });

  it('routes (PANIC zeros) and transport commands both report through it', async () => {
    const route: Mapping = { id: 'r1', src: 'AN·ENERGY', curve: 'energy', color: '#fff', target: 'TD', addr: '/strukture/x/r1', kind: 'OSC', on: true, songId: null };
    const set = defaultSettings();
    useSettings.getState().replace({
      ...set, mirrorOn: false, dests: [{ on: true, name: 'TD', host: '10.0.0.9', port: '7000' }],
      transportApps: set.transportApps.map((a) => ({ ...a, on: a.id === 'tapp_resolume', host: '10.0.1.24', port: '7000' })),
    });
    setMappings([route]);
    fail();
    panic(); await flush();
    expect(lines()).toContain(`warn OSC to 10.0.0.9:7000 not sent — ${WRITE}`);
    setTransportSender(null);
    sendTransport('play', undefined, true); await flush();
    expect(lines()).toContain(`warn OSC to 10.0.1.24:7000 not sent — ${WRITE}`);
  });
});
