/**
 * BACKUP STRUKTURE [0.43.0] — TC FOLLOW at a takeover (§2.12 tcfollow, R20). The computer that takes over may hear the
 * old LIVE computer's own timecode (which died with it) or, from now on, its own. So: an Art-Net engine whose last sender
 * was the other computer stands down at once; every chasing engine gets 2 s in which a lost lock pauses nothing, and is
 * then adopted (engaged — a later stop of the clock pauses, nothing re-seeks the running transport) when it is still
 * locked and, on Art-Net, not on this computer's own timecode — else it stands down, until its row is changed. LTC and
 * MTC have the 2 s rule only.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { adoptTcFollow, DEFAULT_ENGINES, resetTcFollowForTest, runFollow, tcFollowMemForTest, tcFollowStoodDown, useTimecode, type NativeEngineState, type TcEngine } from './timecode';
import { TC_ADOPT_MS, tcAdoptVerdict, type TcAdoptVerdict } from './tcFollow';
import { now, pause, play, seekTo, setTransportOwner, useTransport } from './clock';
import { resetBackupGateForTest } from './backupGate';
import { emitInbox, resetBackupHooksForTest, runRoleSteps } from './backupHooks';
import { logEntries } from '@/log/log';
import { perfClock } from '@/test/gateTestKit';

describe('the verdict (pure)', () => {
  const ART: Pick<TcEngine, 'src'> = { src: 'Art-Net' }, LTC: Pick<TcEngine, 'src'> = { src: 'LTC' };
  const L = { inputLocked: true }, U = { inputLocked: false };
  it('Art-Net: the other computer\'s → at once; in 2 s wait; then locked and not its own → adopt, its own → self, unlocked → lost', () => {
    expect(tcAdoptVerdict(ART, L, 'peer', 0, 2000)).toBe('peer');
    expect(tcAdoptVerdict(ART, U, 'other', 1999, 2000)).toBe('wait');
    expect(tcAdoptVerdict(ART, L, 'other', 2000, 2000)).toBe('adopt');
    expect(tcAdoptVerdict(ART, L, '', 2000, 2000)).toBe('adopt');
    expect(tcAdoptVerdict(ART, L, 'self', 2000, 2000)).toBe('self');
    expect(tcAdoptVerdict(ART, U, 'other', 2000, 2000)).toBe('lost');
    expect(tcAdoptVerdict(ART, null, 'other', 2000, 2000)).toBe('lost');
  });
  it('LTC (and MTC): the 2 s rule only — whose clock it is cannot be told', () => {
    expect(tcAdoptVerdict(LTC, L, 'peer', 0, 2000)).toBe('wait');
    expect(tcAdoptVerdict(LTC, L, 'self', 2000, 2000)).toBe('adopt');
    expect(tcAdoptVerdict(LTC, U, 'other', 2000, 2000)).toBe('lost');
  });
});

describe('TC FOLLOW adopted at a takeover', () => {
  const ART = 3, LTC = 2;
  let perf: ReturnType<typeof perfClock>;
  let said: string[] = [];
  let artnetTc = 'other';
  /** the native snapshot: each slot locked at a show second (the song's TC offset is 01:00:00:00), or not locked */
  const nat = (slots: Record<number, number | 'lost' | 'stopped'>): (NativeEngineState | null)[] => DEFAULT_ENGINES().map((_, i) => {
    const v = slots[i];
    if (v === undefined) return null;
    if (typeof v === 'number') return { inputLocked: true, sourceState: 'locked', timecode: '', currentSec: v, generatorRunning: false };
    return { inputLocked: false, sourceState: v === 'stopped' ? 'stopped' : '', timecode: '', currentSec: 3600, generatorRunning: false };
  });
  const engines = (o: Partial<Record<number, Partial<TcEngine>>>) => DEFAULT_ENGINES().map((en, i) => (o[i] ? { ...en, ...o[i] } : en));
  const takeOver = () => adoptTcFollow({ live: [{ slot: ART, lead: 0.02 }], artnetTc: () => artnetTc, said: (slot, why: Exclude<TcAdoptVerdict, 'wait'> | 'adopted') => { said.push(`${slot + 1} ${why}`); } });
  /** where the house clock is now, if it has run since the takeover with the transport (10 s into the song at 50 000 ms) */
  const clockNow = () => 3610 + (performance.now() - 50000) / 1000;

  beforeEach(() => {
    perf = perfClock(50000);
    setTransportOwner('local', 'test');
    delete window.__STRUKTURE_BACKUP_BOOT__;
    resetBackupGateForTest();
    resetTcFollowForTest();
    said = [];
    artnetTc = 'other';
    if (useTransport.getState().playing) pause();
    useApp.setState({ songs: [], activeSong: 0 });
    useApp.getState().addSong({ name: 'Glow', dur: 245, bpm: 120, nEv: 0, source: '' });
    useApp.getState().updateSong(0, { tcOffset: '01:00:00:00' });
    useApp.setState({ activeSong: 0, ready: true });
    useSettings.getState().update('fps', '30');
    useTransport.setState({ dur: 245 });
    useTimecode.setState({ engines: engines({ [ART]: { on: true, src: 'Art-Net', rate: '30', follow: true } }) });
    // the transport as the takeover leaves it: playing, 10 s in
    seekTo(10);
    play();
  });
  afterEach(() => {
    if (useTransport.getState().playing) pause();
    resetTcFollowForTest();
    resetBackupHooksForTest();
    useTimecode.setState({ engines: DEFAULT_ENGINES() });
    useTransport.setState({ dur: 60 });
    useApp.setState({ songs: [], activeSong: 0 });
    perf.restore();
  });

  it('Art-Net heard last from the other computer: FOLLOW stands down at once — and chases nothing until its row changes', () => {
    artnetTc = 'peer';
    takeOver();
    expect(said).toEqual(['4 peer']);
    expect(tcFollowStoodDown(ART)).toBe(true);
    perf.step(3000);
    runFollow(nat({ [ART]: 3700 }));                               // this computer's own Art-Net out, 87 s off: never chased
    perf.step(50);
    runFollow(nat({ [ART]: 3700.05 }));
    expect(now()).toBeCloseTo(13.05, 6);
    expect(tcFollowMemForTest(ART).engaged).toBe(false);
    // the operator switches FOLLOW off and on: it chases again
    useTimecode.setState({ engines: engines({ [ART]: { on: true, src: 'Art-Net', rate: '30', follow: false } }) });
    runFollow(nat({ [ART]: 3700.1 }));
    useTimecode.setState({ engines: engines({ [ART]: { on: true, src: 'Art-Net', rate: '30', follow: true } }) });
    expect(tcFollowStoodDown(ART)).toBe(false);
  });

  it('locked through 2 s and the sender another: adopted — in step, no re-seek; the clock\'s stop then pauses', () => {
    takeOver();
    for (let t = 0; t < TC_ADOPT_MS; t += 500) {
      runFollow(nat({ [ART]: clockNow() + (t === 1000 ? 0.3 : 0) }));   // 300 ms off once inside the 2 s: no re-seek yet
      perf.step(500);
    }
    expect(said).toEqual([]);
    runFollow(nat({ [ART]: clockNow() }));
    expect(said).toEqual(['4 adopted']);
    expect(tcFollowMemForTest(ART)).toMatchObject({ engaged: true, started: true, held: false, lead: 0.02 });
    expect(now()).toBeCloseTo(12, 6);
    perf.step(50); runFollow(nat({ [ART]: clockNow() }));
    expect(useTransport.getState().playing).toBe(true);
    expect(now()).toBeCloseTo(12.05, 6);
    // the house clock stops: after the 250 ms grace the transport pauses (an engine never adopted would ignore it)
    perf.step(50); runFollow(nat({ [ART]: 'stopped' }));
    perf.step(300); runFollow(nat({ [ART]: 'stopped' }));
    expect(useTransport.getState().playing).toBe(false);
  });

  it('this computer\'s own Art-Net timecode after the 2 s: FOLLOW stands down', () => {
    takeOver();
    runFollow(nat({ [ART]: clockNow() }));
    perf.step(TC_ADOPT_MS);
    artnetTc = 'self';
    runFollow(nat({ [ART]: clockNow() + 0.5 }));
    expect(said).toEqual(['4 self']);
    perf.step(1000);
    runFollow(nat({ [ART]: clockNow() + 0.5 }));
    expect(now()).toBeCloseTo(13, 6);                              // its own clock half a second off: never chased
  });

  it('the lock lost inside the 2 s: nothing paused meanwhile, and FOLLOW stands down — the transport runs on', () => {
    takeOver();
    perf.step(300);
    runFollow(nat({ [ART]: 'lost' }));
    perf.step(400);
    runFollow(nat({ [ART]: 'stopped' }));
    expect(useTransport.getState().playing).toBe(true);
    perf.step(TC_ADOPT_MS);
    runFollow(nat({ [ART]: 'lost' }));
    expect(said).toEqual(['4 lost']);
    expect(useTransport.getState().playing).toBe(true);
    perf.step(500);
    runFollow(nat({ [ART]: clockNow() + 3 }));                       // a clock again (perhaps its own): not chased
    expect(now()).toBeCloseTo(13.2, 6);
  });

  it('LTC: the 2 s rule only — the other computer\'s Art-Net makes no difference to it', () => {
    useTimecode.setState({ engines: engines({ [LTC]: { on: true, src: 'LTC', rate: '30', follow: true } }) });
    artnetTc = 'peer';
    takeOver();
    expect(said).toEqual([]);
    runFollow(nat({ [LTC]: clockNow() }));
    perf.step(TC_ADOPT_MS);
    artnetTc = 'self';
    runFollow(nat({ [LTC]: clockNow() }));
    expect(said).toEqual(['3 adopted']);
    expect(tcFollowMemForTest(LTC)).toMatchObject({ engaged: true, started: true });
  });

  it('the tcfollow step: a computer that stood by puts its engines to the proof with the beat\'s word, and the LOG names the engine', async () => {
    window.__STRUKTURE_BACKUP_BOOT__ = { enabled: true, designation: 'BACKUP', holds: { osc: true, dmx: true, midi: true, audio: true } };
    resetBackupGateForTest();
    const { startBackupFollow } = await import('./backupFollow');
    const stop = startBackupFollow();
    try {
      await runRoleSteps({ role: 'standby', epoch: 2, cause: 'boot', forced: false });
      emitInbox({ kind: 'beat', role: 'standby', epoch: 2, watch: 'quiet', monoSec: 1, artnetTc: 'peer' });
      await runRoleSteps({ role: 'live', epoch: 3, cause: 'quiet', forced: false, stoodBy: true });
      expect(tcFollowStoodDown(ART)).toBe(true);
      expect(logEntries().some((e) => e.src === 'backup' && e.level === 'warn' && e.msg === 'BACKUP — ENG 4 stops following: it followed the other computer\'s own timecode')).toBe(true);
    } finally { stop(); delete window.__STRUKTURE_BACKUP_BOOT__; resetBackupGateForTest(); setTransportOwner('local', 'test'); }
  });

  it('the show taken back after a hand-over failed is no takeover: the computer keeps its own TC FOLLOW (it never followed the other one)', async () => {
    window.__STRUKTURE_BACKUP_BOOT__ = { enabled: true, designation: 'MAIN', holds: { osc: true, dmx: true, midi: true, audio: true } };
    resetBackupGateForTest();
    const { startBackupFollow } = await import('./backupFollow');
    const stop = startBackupFollow();
    const before = logEntries().length;
    try {
      // RECLAIM handed the show over at T: this computer stood by; the other never went LIVE, and 3 s on it takes it back
      await runRoleSteps({ role: 'standby', epoch: 4, cause: 'handover', forced: false });
      emitInbox({ kind: 'beat', role: 'standby', epoch: 4, watch: 'ok', monoSec: 1, artnetTc: 'peer' });
      await runRoleSteps({ role: 'live', epoch: 5, cause: 'handoverFailed', forced: false, stoodBy: true });
      expect(tcFollowStoodDown(ART)).toBe(false);
      expect(logEntries().slice(before).some((e) => e.src === 'backup' && /stops following/.test(e.msg))).toBe(false);
    } finally { stop(); delete window.__STRUKTURE_BACKUP_BOOT__; resetBackupGateForTest(); setTransportOwner('local', 'test'); }
  });
});
