import { beforeEach, describe, expect, it, vi } from 'vitest';
import { backupClockTime, backupLogLine, type BackupLogContext } from './backupLog';
import type { BackupEventCode } from './backupProtocol';
import { clearLog, logEntries, logOnce } from '@/log/log';

/**
 * 0.43.0 BACKUP STRUKTURE — the LOG line of every BACKUP event (§4.3): each code is exactly one line under `backup`, in
 * the table's words and level, never `error`; the lasting states (public-network, peer-quiet, page-slow) are logOnce
 * lines that show again once the state is over.
 */
const AT = Date.UTC(2026, 9, 23, 21, 14, 7);
const T = backupClockTime(AT);
const ON_BACKUP: BackupLogContext = { host: 'STAGE-A', designation: 'BACKUP' };
const ON_MAIN: BackupLogContext = { host: 'STAGE-B', designation: 'MAIN' };

type Row = [code: BackupEventCode, fields: Record<string, unknown>, ctx: BackupLogContext, level: 'info' | 'warn', msg: string];

/** one row per code and branch, as §4.3 words them (the ctx names the other computer) */
const ROWS: Row[] = [
  ['enabled', { designation: 'MAIN' }, ON_MAIN, 'info', 'BACKUP on — this computer is the MAIN · outputs held until the BACKUP is heard or 5 s pass'],
  ['enabled', { designation: 'BACKUP' }, ON_BACKUP, 'info', 'BACKUP on — this computer is the BACKUP · STANDBY, outputs held'],
  ['disabled', {}, ON_BACKUP, 'info', 'BACKUP off — this computer\'s outputs are its own again'],
  ['designation-auto', { designation: 'BACKUP' }, ON_BACKUP, 'info', 'BACKUP — this computer is set to BACKUP (a MAIN was found on the network)'],
  ['listen-failed', { listenCode: 'port-in-use', port: 47950 }, ON_MAIN, 'warn', 'BACKUP is not listening — port 47950 is taken by another program'],
  ['public-network', { adapter: 'Ethernet 2' }, ON_BACKUP, 'warn', 'BACKUP — Windows files Ethernet 2 as Public: make it Private, or allow StruKture on public networks'],
  ['found', { designation: 'MAIN' }, ON_BACKUP, 'info', 'BACKUP — found STAGE-A (MAIN) on the show network'],
  ['paired', { designation: 'MAIN', role: 'live', version: '0.43.0', build: '160', paths: 2 }, ON_BACKUP, 'info', 'BACKUP — paired with STAGE-A (MAIN · LIVE), StruKture 0.43.0 build 160, over 2 paths'],
  ['refused-token', {}, ON_BACKUP, 'warn', 'BACKUP — STAGE-A is not paired: the tokens differ — set the same token on both computers (Settings › BACKUP)'],
  ['lockout', {}, ON_MAIN, 'warn', 'BACKUP — the other computer\'s pairing failed 5 times: it waits 60 s'],
  ['refused-busy', {}, ON_BACKUP, 'warn', 'BACKUP — STAGE-A already has a backup: only one pair works'],
  ['refused-designation', { designation: 'MAIN' }, ON_MAIN, 'warn', 'BACKUP — two computers are set to MAIN — set one of them to the other (Settings › BACKUP)'],
  ['refused-network', { why: 'auth-network', address: '192.168.1.20' }, ON_BACKUP, 'warn', 'BACKUP — STAGE-A takes this computer only from its own show network — put both on one network, or tick Allow routed computers (Settings › BACKUP)'],
  ['compat-refused', { why: 'schema', version: '0.44.0', build: '170', sch: 10, mine: '0.43.0', mineBuild: '160', mineSch: 9 }, ON_BACKUP, 'warn', 'BACKUP — versions differ: this computer 0.43.0 (build 160), STAGE-A 0.44.0 (schema 10) — nothing is copied and this computer never takes over by itself'],
  ['compat-warn', { why: 'build', version: '0.43.0', build: '159', mine: '0.43.0', mineBuild: '160' }, ON_BACKUP, 'info', 'BACKUP — STAGE-A runs StruKture 0.43.0 build 159, this computer build 160 — the show is copied; install one build on both'],
  ['boot-live', {}, ON_MAIN, 'info', 'BACKUP — this computer is LIVE (no BACKUP heard within 5 s)'],
  ['boot-ambiguous', { why: 'bye-armed' }, ON_MAIN, 'warn', 'BACKUP — this computer stays STANDBY: the BACKUP may have taken over and cannot be heard — check the network, or press RECLAIM (Settings › BACKUP)'],
  ['standby', {}, ON_BACKUP, 'info', 'BACKUP — STAGE-A is LIVE · this computer is STANDBY and follows it'],
  ['copying', { songs: 18, projectBytes: 4.9 * 1048576, toCopy: 3, bytesToCopy: 712 * 1048576 }, ON_BACKUP, 'info', 'BACKUP — copying the show from STAGE-A: 18 songs, 4.9 MB project · 3 songs to copy (712 MB)'],
  ['in-sync', { rev: 482 }, ON_BACKUP, 'info', 'BACKUP — in step with STAGE-A at change 482 · armed in 10 s'],
  ['armed', {}, ON_BACKUP, 'info', 'BACKUP — ARMED: this computer takes over if STAGE-A is quiet for 3 s'],
  ['disarmed', { reason: 'show-changed' }, ON_BACKUP, 'info', 'BACKUP — no longer armed: the show changed on STAGE-A'],
  ['peer-quiet', { quietMs: 1000, limitMs: 3000 }, ON_BACKUP, 'warn', 'BACKUP — STAGE-A went quiet (1.0 s) · taking over in 2.0 s unless it is heard'],
  ['peer-back', { afterMs: 2100 }, ON_BACKUP, 'info', 'BACKUP — STAGE-A is heard again after 2.1 s — nothing changed'],
  ['took-over', { cause: 'quiet', fromHost: 'STAGE-A', quietMs: 3000, atWallMs: AT }, ON_BACKUP, 'warn', `BACKUP — this computer (BACKUP) took over from STAGE-A at ${T} — it was quiet for 3.0 s · outputs are LIVE here`],
  ['took-over', { cause: 'page', fromHost: 'STAGE-A', quietMs: 3000, atWallMs: AT }, ON_BACKUP, 'warn', `BACKUP — this computer took over from STAGE-A at ${T} — its window stopped for 3.0 s while it played`],
  ['took-over', { cause: 'showLost', fromHost: 'STAGE-A', atWallMs: AT }, ON_BACKUP, 'warn', `BACKUP — this computer took over from STAGE-A at ${T} — its window reloaded with no show open while it played`],
  ['took-over', { cause: 'link', fromHost: 'STAGE-A', atWallMs: AT }, ON_BACKUP, 'warn', `BACKUP — this computer took over from STAGE-A at ${T} — it lost the show network`],
  ['took-over', { cause: 'bye', fromHost: 'STAGE-A', atWallMs: AT }, ON_BACKUP, 'warn', 'BACKUP — STAGE-A quit · this computer took over at once'],
  ['took-over-not-ready', { songId: 's1', title: 'Song One' }, ON_BACKUP, 'warn', 'BACKUP — took over before "Song One" was ready here — it plays once its audio is decoded'],
  ['taken-over', { byHost: 'STAGE-B', atWallMs: AT }, { host: 'STAGE-B', designation: 'MAIN' }, 'warn', `BACKUP — STAGE-B took over from this computer at ${T} · this computer is STANDBY now; RECLAIM gives the show back`],
  ['not-taking-over', { veto: 'main-heard' }, ON_BACKUP, 'warn', 'BACKUP — STAGE-A went quiet but this computer did NOT take over: it still hears the MAIN on the show network — only the link between the two computers is down'],
  ['not-taking-over', {}, ON_BACKUP, 'warn', 'BACKUP — STAGE-A went quiet but this computer is not armed — it does not take over by itself'],
  ['handover-done', { side: 'promote', atWallMs: AT }, ON_MAIN, 'warn', `BACKUP — RECLAIM: this computer (MAIN) took over from STAGE-B at ${T} · STAGE-B stands by`],
  ['handover-done', { side: 'demote', atWallMs: AT }, ON_BACKUP, 'warn', `BACKUP — STAGE-A reclaimed the show at ${T} · this computer is STANDBY`],
  ['handover-done', { side: 'promote', atWallMs: AT }, ON_BACKUP, 'warn', `BACKUP — TAKE OVER: this computer took over from STAGE-A at ${T} · STAGE-A stands by`],
  ['forced', { problem: 'not-in-sync' }, ON_BACKUP, 'warn', 'BACKUP — TAKE OVER ANYWAY (not in step) · no DMX overlap: one zero frame, then STAGE-A stops'],
  ['handover-failed', { failure: 'no-ack' }, ON_MAIN, 'warn', 'BACKUP — RECLAIM did not reach STAGE-B — nothing changed'],
  ['handover-failed', { failure: 'refused', reason: 'switching' }, ON_BACKUP, 'warn', 'BACKUP — TAKE OVER refused by STAGE-A: it is switching songs — nothing changed'],
  ['handover-fallback', {}, ON_MAIN, 'warn', 'BACKUP — STAGE-B did not go LIVE after the hand-over · this computer is LIVE again'],
  ['fenced', {}, ON_MAIN, 'warn', 'BACKUP — STAGE-B is LIVE with a newer term · this computer stands by at once'],
  ['two-live', {}, ON_BACKUP, 'warn', 'BACKUP — both computers said LIVE at the same term · the MAIN stays LIVE; this computer stands down'],
  ['stale-live', {}, ON_MAIN, 'warn', 'BACKUP — STAGE-B still says LIVE at an older term — it stands down when it hears this one'],
  ['peer-backup-off', {}, ON_BACKUP, 'warn', 'BACKUP — BACKUP was switched off on STAGE-A — this computer stays STANDBY: switch BACKUP off here too, or TAKE OVER'],
  ['show-changed', { name: 'Arena Tour' }, ON_BACKUP, 'info', 'BACKUP — the show changed on STAGE-A ("Arena Tour") · full copy when a show is open on STAGE-A'],
  // File › New on the LIVE computer: a new show id with no show open — the copy waits for one, not for this computer's stop
  ['show-changed', {}, ON_BACKUP, 'info', 'BACKUP — the show changed on STAGE-A · full copy when a show is open on STAGE-A'],
  ['side-copy', { file: 'C:\\StruKture\\Projects\\Arena Tour\\Arena Tour.before-sync-20261023-211407.struk' }, ON_MAIN, 'info', 'BACKUP — kept this computer\'s own copy as "Arena Tour.before-sync-20261023-211407.struk" before the copy'],
  ['second-folder', { title: 'Song One' }, ON_BACKUP, 'info', 'BACKUP — "Song One" gets a second song folder here: this computer has the same audio under another song'],
  ['dmx-tail', {}, ON_MAIN, 'info', 'BACKUP — DMX hand-over: this computer sends the same DMX for 11 s, then one zero frame'],
  ['dmx-zero', { universes: 4 }, ON_MAIN, 'info', 'BACKUP — DMX: one zero frame to 4 universes, then nothing'],
  ['slip-reverted', {}, ON_BACKUP, 'info', 'BACKUP — an edit on this STANDBY computer was undone — the LIVE computer edits the show'],
  ['deck-hold', { player: 2 }, ON_BACKUP, 'info', 'BACKUP — DECK SYNC holds FOLLOW until player 2 is heard again (joining the players, about 4 s)'],
  ['tc-self', { slot: 0 }, ON_BACKUP, 'warn', 'BACKUP — ENG 1 stops following: it followed STAGE-A\'s own timecode'],
  ['analysis-applied', { title: 'Song One' }, ON_BACKUP, 'info', 'BACKUP — "Song One" now plays STAGE-A\'s analysis'],
  ['midi-suspect', { ms: 2400 }, ON_MAIN, 'info', 'BACKUP — MIDI held for 2.4 s after this window stalled, until the host confirmed it is LIVE'],
  ['page-slow', { hz: 2 }, ON_BACKUP, 'warn', 'BACKUP — this window runs at 2 Hz while it stands by — keep it visible and the computer plugged in'],
  ['rejected', { n: 12, why: 'mac' }, ON_MAIN, 'warn', 'BACKUP — dropped 12 messages that were not the other computer\'s (wrong MAC)'],
  ['boot-unclean', {}, ON_MAIN, 'warn', 'BACKUP — StruKture stopped unexpectedly on this computer last time while it was LIVE'],
];

/** every code of BackupEventCode, so a code added without a line fails here */
const CODES: Record<BackupEventCode, true> = {
  enabled: true, disabled: true, 'designation-auto': true, 'listen-failed': true, 'public-network': true, found: true, paired: true, 'refused-token': true, lockout: true,
  'refused-busy': true, 'refused-designation': true, 'refused-network': true, 'compat-refused': true, 'compat-warn': true, 'boot-live': true, 'boot-ambiguous': true, standby: true, copying: true,
  'in-sync': true, armed: true, disarmed: true, 'peer-quiet': true, 'peer-back': true, 'took-over': true, 'took-over-not-ready': true, 'taken-over': true, 'not-taking-over': true,
  'handover-done': true, forced: true, 'handover-failed': true, 'handover-fallback': true, fenced: true, 'two-live': true, 'stale-live': true, 'peer-backup-off': true,
  'show-changed': true, 'side-copy': true, 'second-folder': true, 'dmx-tail': true, 'dmx-zero': true, 'slip-reverted': true, 'deck-hold': true, 'tc-self': true,
  'analysis-applied': true, 'midi-suspect': true, 'page-slow': true, rejected: true, 'boot-unclean': true,
};

const line = (code: string, fields: Record<string, unknown> = {}, ctx: BackupLogContext = ON_BACKUP) =>
  backupLogLine({ code, level: 'info', ...fields } as Parameters<typeof backupLogLine>[0], ctx);

describe('backupLogLine — every event is one line in the table\'s words', () => {
  beforeEach(() => clearLog());

  it('covers every native event code', () => {
    expect(new Set(ROWS.map((r) => r[0]))).toEqual(new Set(Object.keys(CODES)));
  });

  for (const [code, fields, ctx, level, msg] of ROWS) {
    it(`${code} ${JSON.stringify(fields)}`, () => {
      const l = line(code, fields, ctx);
      expect(l).toMatchObject({ level, msg });
    });
  }

  it('never `error`, whatever level the host gave; an unknown code keeps the host\'s warn or info', () => {
    for (const [code, fields, ctx] of ROWS) {
      const l = backupLogLine({ code, level: 'error' as never, ...fields } as Parameters<typeof backupLogLine>[0], ctx)!;
      expect(['info', 'warn']).toContain(l.level);
    }
    expect(line('a-new-code', { level: 'warn' })).toEqual({ level: 'warn', msg: 'BACKUP — a new code' });
    expect(backupLogLine({ code: 'mystery', level: 'error' as never }, ON_BACKUP)).toEqual({ level: 'info', msg: 'BACKUP — mystery' });
    expect(backupLogLine({ code: '', level: 'info' }, ON_BACKUP)).toBeNull();
  });

  it('names the other computer by the event\'s own name, else the context\'s, else "the other computer" — printable and at most 40 characters', () => {
    expect(line('armed', {}, { host: '', designation: 'BACKUP' })!.msg).toBe('BACKUP — ARMED: this computer takes over if the other computer is quiet for 3 s');
    expect(line('standby', { host: 'FOH\u0007-RACK' })!.msg).toBe('BACKUP — FOH-RACK is LIVE · this computer is STANDBY and follows it');
    expect(line('standby', { host: 'X'.repeat(80) })!.msg).toContain(`${'X'.repeat(40)} is LIVE`);
    expect(line('taken-over', { atWallMs: AT }, { host: 'STAGE-A', designation: 'BACKUP' })!.msg).toBe(`BACKUP — STAGE-A took over from this computer at ${T} · this computer is STANDBY now; TAKE OVER takes it back`);
  });

  it('a veto is said with the LIVE computer\'s designation: the MAIN, or the BACKUP when the MAIN stands by', () => {
    expect(line('not-taking-over', { veto: 'deaf' })!.msg).toBe('BACKUP — STAGE-A went quiet but this computer did NOT take over: it hears nothing of the show network — its own cable or firewall');
    expect(line('not-taking-over', { veto: 'public' }, ON_MAIN)!.msg).toBe('BACKUP — STAGE-B went quiet but this computer did NOT take over: Windows moved its network to Public, and nothing from the BACKUP has come through it since');
  });

  it('reads the events with the fields the native peer posts (BackupPeer.cpp, docs/BACKUP_PROTOCOL.md §15)', () => {
    // not-taking-over: `why` is the veto's code, or 'unarmed'
    expect(line('not-taking-over', { why: 'main-heard', cause: 'quiet', host: 'STAGE-A' })!.msg).toBe('BACKUP — STAGE-A went quiet but this computer did NOT take over: it still hears the MAIN on the show network — only the link between the two computers is down');
    expect(line('not-taking-over', { why: 'unarmed', cause: 'bye', host: 'STAGE-A' })!.msg).toBe('BACKUP — STAGE-A went quiet but this computer is not armed — it does not take over by itself');
    // handover-failed: `why` 'no-ack' | 'refused', the other computer's `reason`
    expect(line('handover-failed', { why: 'no-ack', reclaim: true, host: 'STAGE-B' }, ON_MAIN)!.msg).toBe('BACKUP — RECLAIM did not reach STAGE-B — nothing changed');
    expect(line('handover-failed', { why: 'refused', reason: 'clock', reclaim: false, host: 'STAGE-A' })!.msg).toBe('BACKUP — TAKE OVER refused by STAGE-A: the two clocks disagree — nothing changed');
    expect(line('disarmed', { why: 'versions' })!.msg).toBe('BACKUP — no longer armed: the versions differ');
    expect(line('in-sync', { host: 'STAGE-A', rev: 12, armInMs: 10000 })!.msg).toBe('BACKUP — in step with STAGE-A at change 12 · armed in 10 s');
    expect(line('in-sync', { host: 'STAGE-A', rev: 12, armInMs: 0 })!.msg).toBe('BACKUP — in step with STAGE-A at change 12');
    // lockout: the wait in `seconds`; the address never reaches the LOG
    const lock = line('lockout', { address: '192.168.1.20', seconds: 45 }, ON_MAIN)!.msg;
    expect(lock).toBe('BACKUP — the other computer\'s pairing failed 5 times: it waits 45 s');
    expect(line('refused-network', { why: 'auth-network', address: '192.168.1.20' })!.msg).not.toContain('192.168');
    // compat: a protocol refusal carries no versions
    expect(line('compat-refused', { why: 'proto', host: 'STAGE-A' })!.msg).toBe('BACKUP — versions differ: STAGE-A runs another StruKture (another BACKUP protocol) — nothing is copied and this computer never takes over by itself');
    expect(line('listen-failed', { reason: 'UDP port 47959 is in use on this computer', listenCode: 'port-in-use' })!.msg).toBe('BACKUP is not listening — UDP port 47959 is in use on this computer');
    expect(line('listen-failed', { reason: 'the network adapter Ethernet 3 is not up', listenCode: 'interface-missing' })!.msg).toBe('BACKUP is not listening — the network adapter Ethernet 3 is not up');
    expect(line('boot-ambiguous', { why: 'corrupt' }, ON_MAIN)!.msg).toBe('BACKUP — this computer stays STANDBY: its BACKUP settings file could not be read — SET TOKEN or ↻ NEW TOKEN writes a fresh one (Settings › BACKUP)');
    // TAKE OVER with nobody LIVE, and the ANYWAY form's code
    expect(line('forced', { problem: 'nobody-live', host: 'STAGE-A', epoch: 4 })!.msg).toBe('BACKUP — TAKE OVER: nobody was LIVE — this computer is LIVE now');
    expect(line('forced', { problem: 'never-armed', host: 'STAGE-B', epoch: 5 }, ON_MAIN)!.msg).toBe('BACKUP — RECLAIM ANYWAY (never armed) · no DMX overlap: one zero frame, then STAGE-B stops');
  });

  it('[0.43.0 review, 22] says what the host did, from the fields it posts: LIVE at once when switched on while sending, why the boot went LIVE, two LIVE at one term, a new token', () => {
    // (a) enabled {live}: switched on mid-show while it sent the show — nothing is held
    expect(line('enabled', { designation: 'MAIN', live: true }, ON_MAIN)!.msg).toBe('BACKUP on — this computer (MAIN) stays LIVE: it was sending the show — nothing is held');
    expect(line('enabled', { designation: 'MAIN', live: false }, ON_MAIN)!.msg).toBe('BACKUP on — this computer is the MAIN · outputs held until the BACKUP is heard or 5 s pass');
    expect(line('enabled', { designation: 'BACKUP', live: false })!.msg).toBe('BACKUP on — this computer is the BACKUP · STANDBY, outputs held');
    // (b) boot-live {why}: the usual start, the BACKUP already standing by
    expect(line('boot-live', { why: 'live: the BACKUP stands by', epoch: 3 }, ON_MAIN)!.msg).toBe('BACKUP — this computer is LIVE (the BACKUP stands by)');
    expect(line('boot-live', { why: 'live: no BACKUP heard', epoch: 3 }, ON_MAIN)!.msg).toBe('BACKUP — this computer is LIVE (no BACKUP heard within 5 s)');
    // (c) two-live: only at one term, where the MAIN stays LIVE and the BACKUP stands down (an older term is `fenced`)
    expect(line('two-live', { epoch: 6, host: 'STAGE-A' })!.msg).toBe('BACKUP — both computers said LIVE at the same term · the MAIN stays LIVE; this computer stands down');
    // (d) a new pair token disarms with 'token', never 'BACKUP is off' while BACKUP is on
    expect(line('disarmed', { why: 'token' })!.msg).toBe('BACKUP — no longer armed: the pair token changed');
  });

  it('[0.43.0 review, 57] peer-quiet promises a takeover only when one would come: armed, and no veto standing', () => {
    expect(line('peer-quiet', { quietMs: 1000, limitMs: 3000, armed: false, veto: '' })!.msg).toBe('BACKUP — STAGE-A went quiet (1.0 s) · this computer is not armed — it does not take over by itself');
    expect(line('peer-quiet', { quietMs: 1000, limitMs: 3000, armed: true, veto: 'main-heard' })!.msg).toBe('BACKUP — STAGE-A went quiet (1.0 s) · no takeover while it still hears the MAIN on the show network — only the link between the two computers is down');
    expect(line('peer-quiet', { quietMs: 1000, limitMs: 3000, armed: true, veto: '' })!.msg).toBe('BACKUP — STAGE-A went quiet (1.0 s) · taking over in 2.0 s unless it is heard');
  });

  it('a line never fails on a field left out', () => {
    for (const code of Object.keys(CODES)) {
      const l = line(code, {});
      expect(l!.msg).toMatch(/^BACKUP/);
      expect(l!.msg).not.toMatch(/undefined|NaN|null/);
    }
  });

  it('peer-quiet is a lasting state: once per quiet, again after the other computer is heard (or a takeover)', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(AT);
      // backupNative logs a line with `once` through logOnce
      const quiet = () => { const l = line('peer-quiet', { quietMs: 1000, limitMs: 3000 })!; logOnce(l.level, 'backup', l.once!, l.msg); };
      const count = () => logEntries().filter((e) => e.src === 'backup' && e.msg.includes('went quiet')).length;
      quiet(); quiet();
      expect(count()).toBe(1);
      vi.setSystemTime(AT + 20000);
      quiet();
      expect(count()).toBe(1);                                   // still the same quiet: no second line
      expect(line('peer-back', { afterMs: 1500 })!.once).toBeUndefined();
      quiet();
      expect(count()).toBe(2);                                   // a new quiet after the other computer was heard
      line('took-over', { cause: 'quiet', atWallMs: AT });
      vi.setSystemTime(AT + 40000);
      quiet();
      expect(count()).toBe(3);
    } finally { vi.useRealTimers(); }
    expect(line('page-slow', { hz: 1 })!.once).toBe('backup:page-slow');
    expect(line('public-network', { adapter: 'Wi-Fi' })!.once).toBe('backup:public-network');
  });
});
