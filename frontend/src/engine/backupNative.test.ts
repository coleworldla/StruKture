/**
 * BACKUP STRUKTURE [0.43.0] — the page's side of the native peer: the inbox drains what waited in the boot queue, takes
 * each seq once and never lets an older hold undo a newer one; the poll fills what a lost delivery missed; a restarted
 * host starts the cursors over; the clock map takes the minimum; the holds are level-triggered (X1: a fresh page under a
 * LIVE host opens them within one beat); role steps run when the host's word moves the page to the other side — none for
 * a page that boots LIVE, the promote steps when BACKUP goes off (X6), the demote steps again when it comes back on at the
 * same epoch — and a scheduled handover runs them at its instant on the page clock; one the host called off after that
 * instant gives the page back to the host's word.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applyStatus, backupPartsReady, monoAt, perfAt, refreshBackupStatus, resetBackupNativeForTest, startBackup } from './backupNative';
import { onInbox, PROMOTE_ORDER, DEMOTE_ORDER, registerRoleStep, resetBackupHooksForTest, type RoleChange, type RoleStep } from './backupHooks';
import { backupOn, heldMidiPort, isStandbyNow, outputsHeld, resetBackupGateForTest } from './backupGate';
import { applyBackupStatus, resetBackupStoreForTest, setOwnReadiness, useBackup } from './backupStore';
import { pause, play, transportOwner, useTransport } from './clock';
import { isStandbyView } from './standbyPolicy';
import type { BackupStatus } from './backupProtocol';
import { PROJECT_SCHEMA } from './project';
import { fakePeer, fakeStatus, installBackupHost, settle, uninstallBackupHost, type FakeBackupHost } from '@/test/backupTestKit';
import { fakeMidiPort, perfClock } from '@/test/gateTestKit';
import { logEntries } from '@/log/log';
import { usePrefs } from '@/persist/prefs';
import { useSettings } from '@/settings/settings';

const OPEN = { osc: false, dmx: false, midi: false, audio: false };
const HELD = { osc: true, dmx: true, midi: true, audio: true };

beforeAll(async () => {
  // the push and the versions read these after the boot: load them once, cold, here (one after the other, as the page does)
  await import('./routing');
  await import('./songs');
  await import('./timecode');
  await import('./project');
  await import('./library');
  await import('./parameterEvaluation');
  await import('./lanesFeedTypes');
}, 60000);

let perf: ReturnType<typeof perfClock> | null = null;
afterEach(() => {
  resetBackupNativeForTest();
  resetBackupHooksForTest();
  resetBackupGateForTest();
  resetBackupStoreForTest();
  uninstallBackupHost();
  perf?.restore();
  perf = null;
  vi.useRealTimers();
});

/** every role step, recorded as `step:role@epoch` */
function recordSteps(): string[] {
  const got: string[] = [];
  for (const s of new Set<RoleStep>([...PROMOTE_ORDER, ...DEMOTE_ORDER])) registerRoleStep(s, (c: RoleChange) => { got.push(`${s}:${c.role}@${c.epoch}`); });
  return got;
}
async function started(o: Parameters<typeof installBackupHost>[0] = {}): Promise<FakeBackupHost> {
  const h = installBackupHost(o);
  startBackup();
  await settle();
  await backupPartsReady();
  return h;
}

describe('the inbox', () => {
  it('drains what waited in the boot queue, then takes deliveries itself', async () => {
    const h = installBackupHost({ role: 'boot' });
    h.inbox([{ kind: 'holds', ...OPEN }]);                         // before the page's module ran: queued
    expect(window.__STRUKTURE_BACKUP_Q__).toHaveLength(1);
    expect(outputsHeld('midi')).toBe(true);
    startBackup();
    expect(window.__STRUKTURE_BACKUP_Q__).toHaveLength(0);
    expect(outputsHeld('midi')).toBe(false);
    h.inbox([{ kind: 'holds', ...HELD }]);
    expect(outputsHeld('midi')).toBe(true);
    await settle();
  });

  it('takes each seq once', async () => {
    const h = await started();
    let n = 0;
    onInbox('event', () => { n++; });
    const [ev] = h.inbox([{ kind: 'event', code: 'found', level: 'info' }]);
    window.__STRUKTURE_BACKUP_IN__!({ monoSec: h.monoNow(), msgs: [ev, ev] });
    expect(n).toBe(1);
    expect(logEntries().filter((e) => e.src === 'backup' && e.msg.includes('found'))).toHaveLength(1);
  });

  it('the poll fills a delivery that was lost; the same message delivered later is not taken again', async () => {
    const h = await started();
    const codes: string[] = [];
    onInbox('event', (m) => { codes.push(String(m.code)); });
    const [lost] = h.inbox([{ kind: 'event', code: 'paired', level: 'info' }], { deliver: false });
    expect(codes).toEqual([]);
    await refreshBackupStatus();
    expect(codes).toEqual(['paired']);
    window.__STRUKTURE_BACKUP_IN__!({ monoSec: h.monoNow(), msgs: [lost] });
    expect(codes).toEqual(['paired']);
  });

  it('an older hold never undoes a newer one — from the ring, or from a status older than it', async () => {
    const h = await started({ role: 'standby', epoch: 2 });
    h.inbox([{ kind: 'holds', ...HELD }], { deliver: false });     // seq n: lost
    h.inbox([{ kind: 'holds', ...OPEN }]);                         // seq n+1: delivered
    h.status.holds = { osc: false, dmx: false, timecode: false, ltcNative: false, roles: false, tail: false };
    expect(outputsHeld('midi')).toBe(false);
    await refreshBackupStatus();                                   // the ring brings seq n back: older, dropped
    expect(outputsHeld('midi')).toBe(false);
    const open = h.status.holdsSeq;
    applyStatus(fakeStatus({ role: 'standby', epoch: 2, eventSeq: h.status.eventSeq, holdsSeq: open - 1 }));   // holds from before the open
    expect(outputsHeld('midi')).toBe(false);
    applyStatus(fakeStatus({ role: 'standby', epoch: 2, eventSeq: h.status.eventSeq, holdsSeq: open + 1 }));   // newer than it: it applies
    expect(outputsHeld('midi')).toBe(true);
  });

  it('a status whose holds were read before a hold and its ring after it never reopens that hold (holdsSeq)', async () => {
    const h = await started({ role: 'live', epoch: 3 });
    expect(outputsHeld('midi')).toBe(false);
    const openSeq = h.status.holdsSeq;
    // the host demotes: its role and its holds go into the ring before a delivery reaches the page
    const posted = h.inbox([
      { kind: 'role', role: 'standby', epoch: 4, cause: 'fenced', peerDesignation: 'BACKUP', peerHost: 'STAGE-B', atMono: h.monoNow(), forced: false },
      { kind: 'holds', ...HELD },
    ], { deliver: false });
    // the poll's answer: the gate's holds read before the hold (still open, their stamp), the ring and eventSeq after it
    applyStatus(fakeStatus({ role: 'standby', epoch: 4, holds: { osc: false, dmx: false, timecode: false, ltcNative: false, roles: false, tail: false }, holdsSeq: openSeq,
      events: posted as BackupStatus['events'], eventSeq: h.status.eventSeq }), 'poll');
    expect([isStandbyNow(), outputsHeld('midi'), outputsHeld('audio')]).toEqual([true, true, true]);
  });

  it('a host whose eventSeq went backwards restarted: its new seqs are taken', async () => {
    const h = await started();
    const codes: string[] = [];
    onInbox('event', (m) => { codes.push(String(m.code)); });
    h.inbox([{ kind: 'event', code: 'found', level: 'info' }, { kind: 'event', code: 'paired', level: 'info' }, { kind: 'event', code: 'armed', level: 'info' }]);
    await refreshBackupStatus();
    h.restart();
    h.inbox([{ kind: 'event', code: 'boot-live', level: 'info' }], { deliver: false });      // seq 1 again
    await refreshBackupStatus();                                   // asked after seq 3: nothing, but the eventSeq went back
    await settle();                                                // the poll that follows reads the ring from its start
    expect(codes).toEqual(['found', 'paired', 'armed', 'boot-live']);
  });
});

describe('the clock map', () => {
  it('the minimum of (receipt − monoSec) over the deliveries', async () => {
    perf = perfClock(1000);
    const h = await started();
    const at = (p: number, mono: number) => { perf!.at(p); window.__STRUKTURE_BACKUP_IN__!({ monoSec: mono, msgs: [] }); };
    void h;
    at(1000, 0.9);                                                 // 100 ms
    at(2000, 1.95);                                                // 50 ms
    at(3000, 2.92);                                                // 80 ms
    expect(monoAt(4000)).toBeCloseTo(3.95, 9);
    expect(perfAt(3.95)).toBeCloseTo(4000, 6);
  });
});

describe('holds and the role (X1)', () => {
  it('a fresh page under a LIVE host opens its holds within one beat', async () => {
    const h = installBackupHost({ role: 'live', epoch: 5 });
    h.status.role = 'boot';                                        // the status not yet answered
    startBackup();
    expect(outputsHeld('midi')).toBe(true);                        // the boot script: held
    h.beat({ role: 'live', epoch: 5, holds: OPEN });
    expect([outputsHeld('osc'), outputsHeld('dmx'), outputsHeld('midi'), outputsHeld('audio'), isStandbyNow()]).toEqual([false, false, false, false, false]);
    await settle();
  });

  it('the status alone does it too (a page that polls before any beat)', async () => {
    installBackupHost({ role: 'live', epoch: 5 });
    startBackup();
    await refreshBackupStatus();
    expect([outputsHeld('midi'), isStandbyNow(), useBackup.getState().role]).toEqual([false, false, 'live']);
    await settle();
  });

  it('a holds state that reaches the page while BACKUP is off holds once the host turns it on (holds, then the role)', async () => {
    const h = await started({ enabled: false });
    expect(outputsHeld('midi')).toBe(false);
    // Settings › BACKUP › on, the designation set: the host holds its gate (a holds state, stamped) and then says boot
    h.inbox([{ kind: 'holds', ...HELD }]);
    expect(outputsHeld('midi')).toBe(false);                       // still off here: nothing held yet
    h.inbox([{ kind: 'role', role: 'boot', epoch: 4, cause: 'enable', peerDesignation: '', peerHost: '', atMono: h.monoNow(), forced: false }]);
    expect([backupOn(), outputsHeld('midi'), outputsHeld('audio'), outputsHeld('osc')]).toEqual([true, true, true, true]);
    // the next beat carries the same stamp: nothing reopens
    h.beat({ role: 'boot', epoch: 4, holds: HELD });
    expect(outputsHeld('midi')).toBe(true);
    await settle();
  });
});

describe('role steps', () => {
  it('once per side: a first word of STANDBY demotes, LIVE at a new epoch promotes, repeats run nothing', async () => {
    const got = recordSteps();
    const h = await started({ role: 'standby', epoch: 2 });
    await settle();
    expect(got).toEqual(DEMOTE_ORDER.map((s) => `${s}:standby@2`));
    h.role({ role: 'standby', epoch: 2 });
    h.beat({ role: 'standby', epoch: 2 });
    await refreshBackupStatus();
    await settle();
    expect(got).toHaveLength(DEMOTE_ORDER.length);
    h.role({ role: 'live', epoch: 3 });
    await settle();
    expect(got.slice(DEMOTE_ORDER.length)).toEqual(PROMOTE_ORDER.map((s) => `${s}:live@3`));
    expect(h.out('step').map((m) => m.step)).toEqual(['demoted', 'live']);
    h.beat({ role: 'live', epoch: 4 });                            // a newer term while LIVE: still LIVE, nothing runs
    await settle();
    expect(got).toHaveLength(DEMOTE_ORDER.length + PROMOTE_ORDER.length);
  });

  it('a page that boots under a LIVE host is LIVE already: nothing runs until the role changes', async () => {
    const got = recordSteps();
    const h = await started({ role: 'live', epoch: 5 });
    await settle();
    expect(got).toEqual([]);
    h.role({ role: 'standby', epoch: 6 });
    await settle();
    expect(got).toEqual(DEMOTE_ORDER.map((s) => `${s}:standby@6`));
  });

  it('BACKUP switched off on a STANDBY runs the promote steps (X6)', async () => {
    const got = recordSteps();
    const h = await started({ role: 'standby', epoch: 2 });
    await settle();
    h.role({ role: 'off', epoch: 2, holds: OPEN });
    await settle();
    expect(got.slice(DEMOTE_ORDER.length)).toEqual(PROMOTE_ORDER.map((s) => `${s}:off@2`));
    expect([backupOn(), outputsHeld('midi')]).toEqual([false, false]);
  });

  it('STANDBY → BACKUP off → on again at the same epoch (boot, then STANDBY): the demote steps run again', async () => {
    const got = recordSteps();
    const h = await started({ role: 'standby', epoch: 6 });
    await settle();
    h.role({ role: 'off', epoch: 6, holds: OPEN });
    await settle();
    expect(transportOwner()).toBe('local');
    const n = got.length;
    h.role({ role: 'boot', epoch: 6 });                            // enableNow: boot at the stored epoch
    await settle();
    h.role({ role: 'standby', epoch: 6 });                         // the MAIN heard LIVE at the same epoch
    await refreshBackupStatus();
    await settle();
    expect(got.slice(n)).toEqual(DEMOTE_ORDER.map((s) => `${s}:standby@6`));
    expect(transportOwner()).toBe('mirror');
    play();
    expect(useTransport.getState().playing).toBe(false);
  });

  it('a word at a lower epoch than the last (a host that read its backup.json again) is followed: only a handover\'s own step waits for the host', async () => {
    const got = recordSteps();
    const h = await started({ role: 'standby', epoch: 6 });
    await settle();
    h.role({ role: 'live', epoch: 2, cause: 'forced' });
    await settle();
    expect(got.slice(DEMOTE_ORDER.length)).toEqual(PROMOTE_ORDER.map((s) => `${s}:live@2`));
    expect(transportOwner()).toBe('local');
  });

  it('a step that throws is in the LOG; the rest run', async () => {
    const got = recordSteps();
    registerRoleStep('owner', () => { throw new Error('boom'); });
    await started({ role: 'standby', epoch: 2 });
    await settle();
    expect(got).toHaveLength(DEMOTE_ORDER.length);
    expect(logEntries().some((e) => e.src === 'backup' && /the owner step of becoming STANDBY failed \(boom\)/.test(e.msg))).toBe(true);
  });
});

describe('a scheduled handover', () => {
  it('demote at T on the page clock, promote at T + 20 ms with the fire floor; aborted, nothing runs', async () => {
    perf = perfClock(10000);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const got = recordSteps();
    const h = installBackupHost({ role: 'live', epoch: 5, monoOffsetMs: 4000 });   // mono = (perf − 4000) / 1000
    startBackup();
    await vi.advanceTimersByTimeAsync(0);
    await backupPartsReady();
    h.beat({ role: 'live', epoch: 5, holds: OPEN });               // the clock map: offset 4000 ms
    const T = h.monoNow() + 0.3;
    h.inbox([{ kind: 'handover', phase: 'scheduled', side: 'demote', atMono: T, epoch: 6 }]);
    await vi.advanceTimersByTimeAsync(299);
    expect(got).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(got).toEqual(DEMOTE_ORDER.map((s) => `${s}:standby@6`));
    h.role({ role: 'standby', epoch: 6 });                         // the host's own word at T: already done
    await vi.advanceTimersByTimeAsync(0);
    expect(got).toHaveLength(DEMOTE_ORDER.length);

    const floor = { songId: 'song_a', sec: 81.2 };
    const steps: RoleChange[] = [];
    registerRoleStep('gates', (c) => { steps.push(c); });
    const T2 = h.monoNow() + 0.3;
    h.inbox([{ kind: 'handover', phase: 'scheduled', side: 'promote', atMono: T2, epoch: 8, fireFloor: floor }]);
    await vi.advanceTimersByTimeAsync(319);
    expect(steps).toEqual([]);
    await vi.advanceTimersByTimeAsync(2);
    expect(steps).toMatchObject([{ role: 'live', epoch: 8, cause: 'handover', fireFloor: floor, handover: { side: 'promote' } }]);

    const n = got.length;
    h.inbox([{ kind: 'handover', phase: 'scheduled', side: 'demote', atMono: h.monoNow() + 0.3, epoch: 10 }]);
    h.inbox([{ kind: 'handover', phase: 'aborted', side: 'demote', atMono: 0, epoch: 10 }]);
    await vi.advanceTimersByTimeAsync(400);
    expect(got).toHaveLength(n);
  });

  it('a demotion the host called off after the page\'s own step at T: the host\'s LIVE word promotes the page back', async () => {
    const got = recordSteps();
    const h = await started({ role: 'live', epoch: 4 });
    h.beat({ role: 'live', epoch: 4, holds: OPEN });               // a clock sample
    h.inbox([{ kind: 'handover', phase: 'scheduled', side: 'demote', atMono: h.monoNow() + 0.05, epoch: 5 }]);
    await new Promise((r) => setTimeout(r, 90));
    await settle();
    expect(got).toEqual(DEMOTE_ORDER.map((s) => `${s}:standby@5`));
    h.beat({ role: 'live', epoch: 4, holds: OPEN });               // a beat the host sent before T: no flap back
    await settle();
    expect([got.length, transportOwner()]).toEqual([DEMOTE_ORDER.length, 'mirror']);
    // the host cancelled just before T (the ack came late): it stays LIVE at 4
    h.inbox([{ kind: 'handover', phase: 'aborted', side: 'demote', atMono: h.monoNow(), epoch: 5 }]);
    h.beat({ role: 'live', epoch: 4, holds: OPEN });
    await settle();
    expect(got.slice(DEMOTE_ORDER.length)).toEqual(PROMOTE_ORDER.map((s) => `${s}:live@4`));
    expect(transportOwner()).toBe('local');
    play();
    expect(useTransport.getState().playing).toBe(true);
    pause();
  });

  it('the old LIVE page holds its Web MIDI at T, before the host\'s holds reach it; called off, the host\'s holds are its again', async () => {
    const h = await started({ role: 'live', epoch: 4 });
    h.beat({ role: 'live', epoch: 4, holds: OPEN });
    const raw = fakeMidiPort();
    const port = heldMidiPort(raw);
    h.inbox([{ kind: 'handover', phase: 'scheduled', side: 'demote', atMono: h.monoNow() + 0.05, epoch: 5 }]);
    await new Promise((r) => setTimeout(r, 90));
    h.beat({ role: 'live', epoch: 4, holds: OPEN });               // sent before T, here after it
    port.send([0x90, 60, 100]);                                    // a NOTE gate opening past T: the new LIVE computer's
    expect([raw.sent, outputsHeld('midi')]).toEqual([[], true]);
    h.inbox([{ kind: 'handover', phase: 'aborted', side: 'demote', atMono: h.monoNow(), epoch: 5 }]);
    expect(outputsHeld('midi')).toBe(false);
    port.send([0x90, 60, 100]);
    expect(raw.sent).toEqual([[0x90, 60, 100]]);
    await settle();
  });

  it('holds that reached the page while BACKUP was off are the host\'s: a promotion it calls off after the page\'s own step leaves them held [0.43.0 review, R3-P3]', async () => {
    const h = await started({ enabled: false });
    // Settings › BACKUP › on: the host holds its gate (a holds state, stamped), says boot, then STANDBY
    h.status.enabled = true; h.status.role = 'boot'; h.status.epoch = 4;
    h.status.holds = { osc: true, dmx: true, timecode: true, ltcNative: true, roles: true, tail: false };
    h.inbox([{ kind: 'holds', ...HELD }]);
    h.inbox([{ kind: 'role', role: 'boot', epoch: 4, cause: 'enable', peerDesignation: '', peerHost: '', atMono: h.monoNow(), forced: false }]);
    h.status.role = 'standby';
    h.inbox([{ kind: 'role', role: 'standby', epoch: 4, cause: 'boot', peerDesignation: 'MAIN', peerHost: 'STAGE-A', atMono: h.monoNow(), forced: false }]);
    await settle();
    expect([isStandbyNow(), outputsHeld('midi')]).toEqual([true, true]);
    // RECLAIM here: the promotion's schedule carries the fire floor, the page steps at T + 20 ms — then the host calls it off
    h.inbox([{ kind: 'handover', phase: 'scheduled', side: 'promote', atMono: h.monoNow() + 0.05, epoch: 6, fireFloor: { songId: 's', sec: 1 } }]);
    await new Promise((r) => setTimeout(r, 120));
    await settle();
    h.inbox([{ kind: 'handover', phase: 'aborted', side: 'promote', atMono: h.monoNow(), epoch: 6 }]);
    await refreshBackupStatus();
    await settle();
    expect([outputsHeld('midi'), outputsHeld('audio'), outputsHeld('osc'), outputsHeld('dmx')]).toEqual([true, true, true, true]);
  });

  it('a promotion scheduled without its fire floor waits for the host\'s role (which carries it)', async () => {
    const got = recordSteps();
    const h = await started({ role: 'standby', epoch: 6 });
    await settle();
    const n = got.length;
    h.inbox([{ kind: 'handover', phase: 'scheduled', side: 'promote', atMono: h.monoNow(), epoch: 8 }]);
    await settle();
    expect(got).toHaveLength(n);
    h.role({ role: 'live', epoch: 8, cause: 'handover', fireFloor: { songId: 's', sec: 3 } });
    await settle();
    expect(got.slice(n)).toEqual(PROMOTE_ORDER.map((s) => `${s}:live@8`));
  });
});

describe('the first switch-on (X19)', () => {
  it('the 3 s listen (role listen, the gate as it was): the page stays as it stands — its transport, its panels, no steps', async () => {
    const got = recordSteps();
    const h = await started({ enabled: false });
    expect(transportOwner()).toBe('local');
    // Settings › BACKUP › on with no designation yet: the host listens for a MAIN, every output as it was
    applyStatus(fakeStatus({ enabled: true, role: 'listen', designationSet: false, holds: { osc: false, dmx: false, timecode: false, ltcNative: false, roles: false, tail: false } }));
    h.beat({ role: 'listen', epoch: 0, holds: OPEN });
    await settle();
    expect(got).toEqual([]);
    expect([transportOwner(), isStandbyNow(), outputsHeld('midi'), isStandbyView(useBackup.getState())]).toEqual(['local', false, false, false]);
    play();
    expect(useTransport.getState().playing).toBe(true);
    // nothing heard and the page sending: LIVE at once — still nothing to run
    h.role({ role: 'live', epoch: 1, cause: 'enable' });
    await settle();
    expect(got).toEqual([]);
    pause();
  });
});

describe('a STANDBY page (the acceptance of the core)', () => {
  it('refuses play() and its held MIDI port drops bytes; LIVE again, both work', async () => {
    const h = await started({ role: 'standby', epoch: 2 });
    await settle();
    expect(transportOwner()).toBe('mirror');
    play();
    expect(useTransport.getState().playing).toBe(false);
    const raw = fakeMidiPort();
    heldMidiPort(raw).send([0x90, 60, 100]);
    expect(raw.sent).toEqual([]);
    h.role({ role: 'live', epoch: 3 });
    await settle();
    expect(transportOwner()).toBe('local');
    play();
    expect(useTransport.getState().playing).toBe(true);
    pause();
    heldMidiPort(raw).send([0x90, 60, 100]);
    expect(raw.sent).toEqual([[0x90, 60, 100]]);
  });
});

describe('the store\'s chip and readiness', () => {
  const st = (o: Partial<BackupStatus>) => fakeStatus({ session: { up: true, sinceMs: 1, rttMs: 1, offsetMs: 0 }, ...o });
  const chipOf = (s: BackupStatus) => { applyBackupStatus(s); return useBackup.getState().chip; };

  it('hidden while BACKUP is off; HELD · FINDING at boot; NOT LIVE · TAKE OVER? when ambiguous', () => {
    expect(chipOf(st({ enabled: false, role: 'off' })).visible).toBe(false);
    expect(chipOf(st({ role: 'boot' }))).toMatchObject({ visible: true, text: 'HELD · FINDING', tone: 'idle' });
    expect(chipOf(st({ role: 'ambiguous' }))).toMatchObject({ text: 'NOT LIVE · TAKE OVER?', tone: 'bad' });
  });

  it('LIVE: the BACKUP armed, not armed (its first reason), none heard; two LIVE; TOOK OVER until acknowledged', () => {
    const peer = fakePeer({ role: 'standby', armed: true });
    expect(chipOf(st({ role: 'live', epoch: 5, peer }))).toMatchObject({ text: 'LIVE · BACKUP ARMED', tone: 'ok', help: 'This computer runs the show. STAGE-B stands by, in step, and takes over if this one goes quiet for 3 s.' });
    expect(chipOf(st({ role: 'live', epoch: 5, peer: fakePeer({ armed: false, pageHz: 2 }) }))).toMatchObject({ text: 'LIVE · BACKUP NOT ARMED', tone: 'warn', help: 'STAGE-B stands by but would not take over yet: its page runs at 2 Hz. Click for the list.' });
    expect(chipOf(st({ role: 'live', epoch: 5, peer: null, session: { up: false, sinceMs: null, rttMs: null, offsetMs: null } }))).toMatchObject({ text: 'LIVE · NO BACKUP', tone: 'warn' });
    expect(chipOf(st({ role: 'live', epoch: 5, peer: fakePeer({ role: 'live' }) }))).toMatchObject({ text: 'TWO LIVE', tone: 'bad' });
    const at = new Date(2026, 9, 23, 21, 14).getTime();
    const took = st({ role: 'live', epoch: 6, peer, lastTakeover: { atWallMs: at, cause: 'quiet', fromHost: 'STAGE-A', epoch: 6 } });
    // this computer is the MAIN (fakeStatus): RECLAIM is its own button, so the other computer just stands by again [0.43.0 review, 20]
    expect(chipOf(took)).toMatchObject({ text: 'LIVE · TOOK OVER 21:14', tone: 'warn', help: 'This computer took over from STAGE-A (it went quiet). STAGE-A stands by again once it is back.' });
    useBackup.setState({ tookOverAckedAt: at });
    expect(chipOf(took).text).toBe('LIVE · BACKUP ARMED');
  });

  it('STANDBY: ARMED, QUIET counting down (the chip kept while only the countdown moves), NOT TAKING OVER with the veto, NOT ARMED', () => {
    const peer = fakePeer({ designation: 'MAIN', role: 'live', host: 'STAGE-A' });
    expect(chipOf(st({ role: 'standby', armed: true, peer }))).toMatchObject({ text: 'STANDBY · ARMED', tone: 'idle', dot: 'ok' });
    const q = chipOf(st({ role: 'standby', armed: true, peer, watch: 'quiet', quietMs: 1200 }));
    expect(q).toMatchObject({ text: 'QUIET 1.8 s', tone: 'warn', dot: 'warn', help: 'STAGE-A is not heard. At 3 s of quiet this computer takes over.' });
    expect(useBackup.getState().countdownMs).toBe(1800);
    expect(chipOf(st({ role: 'standby', armed: true, peer, watch: 'vetoed', veto: 'deaf', quietMs: 3100 }))).toMatchObject({ text: 'NOT TAKING OVER', tone: 'bad', help: 'STAGE-A is quiet but this computer does not take over: it hears nothing of the show network — its own cable or firewall. TAKE OVER by hand if the show must go on from here.' });
    expect(chipOf(st({ role: 'standby', armed: false, armWhyNot: 'versions', peer }))).toMatchObject({ text: 'STANDBY · NOT ARMED', tone: 'warn', help: 'Outputs held silent. It would NOT take over yet: the versions differ.' });
    const a = chipOf(st({ role: 'standby', armed: true, peer, held: { ...fakeStatus().held, osc: 5 } }));
    expect(chipOf(st({ role: 'standby', armed: true, peer, held: { ...fakeStatus().held, osc: 9 } }))).toBe(a);   // the same chip object
  });

  it('a STANDBY\'s readiness, in order, from the status and its own report', () => {
    applyBackupStatus(st({ role: 'standby', armed: false, inSync: true, inSyncForMs: 4200, compat: 'same', peer: fakePeer({ designation: 'MAIN', role: 'live', host: 'STAGE-A', playing: true }), mirror: { showId: 's1', rev: 482, appliedRev: 482, lagParts: 0, lastPartAgoMs: 100 }, held: { ...fakeStatus().held, osc: 12000, dmx: 44 } }));
    useBackup.setState({ local: { ...useBackup.getState().local, showName: 'Tour', pageHz: 60 } });
    useBackup.setState({ follower: { locked: true, errMs: 12.4 } });
    setOwnReadiness({ showId: 's1', appliedRev: 482, complete: false, locked: true, transportErrMs: 12, songs: 18, songsReady: 15, current: { songId: 'x', ready: true, why: '' },
      missing: [{ songId: 'm1', title: 'Glow', what: ['audio', 'analysis'] }], analysisDiffers: [], stemsDiffer: [], files: { left: 3, bytesLeft: 712 * 1048576 },
      devices: { audioOut: true, ltcOut: true, midiOut: null }, deckSync: 'listening', waitingFull: false, pageHz: 60 });
    expect(useBackup.getState().readiness.map((r) => [r.key, r.tone, r.text])).toEqual([
      ['paired', 'ok', 'Paired with STAGE-A (LIVE)'],
      ['versions', 'ok', 'Same StruKture: 0.43.0 build 160'],
      ['show', 'ok', 'Same show: Tour · change 482'],
      ['songs', 'wait', 'Copying 3 songs — 712 MB to go'],
      ['analysis', 'wait', 'Copying 1 analysis'],
      ['stems', 'ok', 'Every stem the show uses is here'],
      ['transport', 'ok', 'Following — 12 ms'],
      ['outputs', 'ok', 'Outputs held silent — 12 044 held'],
      ['devices', 'ok', 'Audio out and LTC out are here'],
      ['decks', 'ok', 'DECK SYNC listens only — the players see one StruKture'],
      ['armed', 'wait', 'In step for 4 s of 10'],
      ['page', 'ok', 'This page runs at 60 Hz'],
    ]);
    expect(useBackup.getState().chip).toMatchObject({ text: 'STANDBY · COPYING 15/18', tone: 'idle', dot: 'warn' });
  });
});

describe('what the page sends', () => {
  it('the versions, and the push at 20 Hz with the show (id \'\' with none open, X2)', async () => {
    const h = await started({ role: 'standby', epoch: 2 });
    await new Promise((r) => setTimeout(r, 130));
    const v = h.out('versions')[0];
    expect(v).toMatchObject({ kind: 'versions', sch: PROJECT_SCHEMA, anv: 1, ev: 'strukture.eval.3', lf: 'strukture.lanes.1' });
    const pushes = h.out('push');
    expect(pushes.length).toBeGreaterThan(0);
    expect(pushes[0]).toMatchObject({ kind: 'push', pl: false, midiHeld: 0, show: { id: '', rev: expect.any(Number) } });
  });

  it('BACKUP off: one status asked, nothing pushed, nothing held; a browser: nothing at all', async () => {
    const h = await started({ enabled: false });
    await new Promise((r) => setTimeout(r, 120));
    expect(h.out('push')).toEqual([]);
    expect(h.calls.filter(([n]) => n === 'backupStatus')).toHaveLength(1);
    expect([backupOn(), outputsHeld('osc'), outputsHeld('midi')]).toEqual([false, false, false]);
    resetBackupNativeForTest();
    uninstallBackupHost();
    const stop = startBackup();
    expect(window.__STRUKTURE_BACKUP_IN__).toBeUndefined();
    stop();
  });

  it('BACKUP off: the machine-key overlay still follows this computer\'s own devices (a device picked now is this computer\'s)', async () => {
    usePrefs.setState({ backupMachine: null });
    const before = useSettings.getState().set.outDev;
    try {
      await started({ enabled: false });
      await settle(20);
      expect(usePrefs.getState().backupMachine).toBeNull();          // the start keeps nothing
      useSettings.getState().update('outDev', 'RME Fireface');
      expect(usePrefs.getState().backupMachine?.settings.outDev).toBe('RME Fireface');
    } finally {
      resetBackupNativeForTest();
      useSettings.getState().update('outDev', before);
      usePrefs.setState({ backupMachine: null });
    }
  });
});
