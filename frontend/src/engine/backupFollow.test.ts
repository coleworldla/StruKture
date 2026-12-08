/**
 * BACKUP STRUKTURE [0.43.0] — the follower's role steps through the host's words: only a computer that stood by as a
 * STANDBY (the host said `standby`, not only `boot` or `ambiguous`) takes the LIVE computer's followers over when it goes
 * LIVE. A MAIN that boots with BACKUP on and goes LIVE by the boot decision never stood by: its TC FOLLOW is not put to
 * the takeover's 2 s proof, so house timecode that starts later is still chased.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { DEFAULT_ENGINES, resetTcFollowForTest, runFollow, tcFollowStoodDown, useTimecode, type NativeEngineState, type TcEngine } from './timecode';
import { pause, setTransportOwner, useTransport } from './clock';
import { resetBackupGateForTest } from './backupGate';
import { resetBackupHooksForTest } from './backupHooks';
import { backupPartsReady, resetBackupNativeForTest, startBackup } from './backupNative';
import { resetBackupStoreForTest } from './backupStore';
import { installBackupHost, settle, uninstallBackupHost, type FakeBackupHost } from '@/test/backupTestKit';
import { perfClock } from '@/test/gateTestKit';
import { logEntries } from '@/log/log';

beforeAll(async () => {
  // the push and the versions read these after the boot: load them once, cold, here (one after the other, as the page does)
  await import('./routing'); await import('./songs'); await import('./timecode'); await import('./project');
  await import('./library'); await import('./parameterEvaluation'); await import('./lanesFeedTypes');
}, 60000);

const LTC = 2;
const engines = (o: Partial<Record<number, Partial<TcEngine>>>) => DEFAULT_ENGINES().map((en, i) => (o[i] ? { ...en, ...o[i] } : en));
/** the native snapshot: the LTC slot unlocked (no house timecode yet) */
const lost = (): (NativeEngineState | null)[] => DEFAULT_ENGINES().map((_, i) => (i === LTC ? { inputLocked: false, sourceState: '', timecode: '', currentSec: 0, generatorRunning: false } : null));
const backupLines = () => logEntries().filter((e) => e.src === 'backup' && /ENG \d stops following/.test(e.msg));

describe('the followers at a promotion', () => {
  beforeEach(() => {
    useApp.setState({ songs: [], activeSong: 0 });
    useApp.getState().addSong({ name: 'Glow', dur: 245, bpm: 120, nEv: 0, source: '' });
    useApp.getState().updateSong(0, { tcOffset: '01:00:00:00' });
    useApp.setState({ activeSong: 0, ready: true });
    useSettings.getState().update('fps', '30');
    useTransport.setState({ dur: 245 });
    if (useTransport.getState().playing) pause();
    useTimecode.setState({ engines: engines({ [LTC]: { on: true, src: 'LTC', rate: '30', follow: true } }) });
  });
  afterEach(() => {
    resetBackupNativeForTest(); resetBackupHooksForTest(); resetBackupGateForTest(); resetBackupStoreForTest(); uninstallBackupHost();
    resetTcFollowForTest(); setTransportOwner('local', 'test');
    useTimecode.setState({ engines: DEFAULT_ENGINES() });
  });

  async function boot(designation: 'MAIN' | 'BACKUP'): Promise<FakeBackupHost> {
    const h = installBackupHost({ role: 'boot', epoch: 4, designation });
    startBackup();
    await settle();
    await backupPartsReady();
    await settle();
    return h;
  }
  /** no house timecode for 2.5 s after the promotion: the 2 s proof, if the promotion started one, stands the slot down */
  function noTimecodeFor2500ms(): void {
    const perf = perfClock(performance.now());
    try { runFollow(lost()); perf.step(2500); runFollow(lost()); } finally { perf.restore(); }
  }

  it('a MAIN that boots with BACKUP on and goes LIVE by the boot decision keeps its TC FOLLOW', async () => {
    const before = backupLines().length;
    const h = await boot('MAIN');
    h.role({ role: 'live', epoch: 4, cause: 'boot' });             // nobody heard: LIVE at the stored epoch
    await settle();
    noTimecodeFor2500ms();
    expect(tcFollowStoodDown(LTC)).toBe(false);
    expect(backupLines()).toHaveLength(before);
  });

  it('a computer that stood by as STANDBY puts its chasing engines to the proof when it takes over', async () => {
    const h = await boot('BACKUP');
    h.role({ role: 'standby', epoch: 4, cause: 'boot' });          // the MAIN heard LIVE
    await settle();
    h.role({ role: 'live', epoch: 5, cause: 'quiet' });            // the MAIN went quiet
    await settle();
    noTimecodeFor2500ms();
    expect(tcFollowStoodDown(LTC)).toBe(true);
  });
});
