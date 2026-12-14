import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, isReadCall, STANDBY_REFUSAL, toolList } from './mcp';
import { backupForMcp, BACKUP_TOOLS } from './mcpBackup';
import { resetBackupGateForTest, setPageHolds } from './backupGate';
import { applyBackupStatus, resetBackupStoreForTest, setOwnReadiness } from './backupStore';
import { hooks, resetBackupHooksForTest } from './backupHooks';
import { publishShowReport, useShowCheck, type ShowReport } from './showCheckStore';
import { useProject } from './projectStore';
import { E } from './state';
import { fakePeer, fakeStatus, installBackupHost, uninstallBackupHost } from '@/test/backupTestKit';
import { clearLog, logEntries } from '@/log/log';
import type { BackupStatus, StandbyReadiness } from './backupProtocol';

/**
 * 0.43.0 BACKUP over MCP — get_backup_status reads the pair (a read: one LOG line however often it is polled), never
 * the token, never an address, the other computer's name only in its own field; no tool takes over, reclaims or
 * switches BACKUP; on a STANDBY every write is refused with one sentence and a warning line, while `show` and `log`
 * work; a write on the LIVE computer reaches the copy at once (afterMcpWrite); get_show_check carries the pair too.
 */
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, text: r.content[0].text, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const mcpLines = () => logEntries().filter((e) => e.src === 'mcp');
const NOW = Date.now();

const ready = (o: Partial<StandbyReadiness> = {}): StandbyReadiness => ({
  showId: 'show1', appliedRev: 482, complete: true, locked: true, transportErrMs: 4, songs: 18, songsReady: 18, current: { songId: null, ready: true, why: '' },
  missing: [], analysisDiffers: [], stemsDiffer: [], files: { left: 0, bytesLeft: 0 }, devices: { audioOut: true, ltcOut: null, midiOut: null },
  deckSync: 'listening', waitingFull: false, pageHz: 60, ...o,
});

/** this computer the BACKUP, STANDBY and armed, the MAIN (STAGE-A) LIVE, heard over one path */
function standby(o: Partial<BackupStatus> = {}): BackupStatus {
  installBackupHost({ role: 'standby', designation: 'BACKUP', epoch: 7, peer: { designation: 'MAIN', role: 'live', host: 'STAGE-A' } });
  const st = fakeStatus({
    role: 'standby', designation: 'BACKUP', epoch: 7, term: 3, armed: true, armedSinceMs: NOW - 412_000, armWhyNot: '', inSync: true, inSyncForMs: 60_000, compat: 'same',
    peer: fakePeer({ designation: 'MAIN', role: 'live', host: 'STAGE-A', epoch: 7, paths: [{ local: '192.168.1.21', adapter: 'Ethernet 2', peer: '192.168.1.20', state: 'ok', ageMs: 20 }, { local: '169.254.10.2', adapter: 'Ethernet 3', peer: '169.254.10.1', state: 'ok', ageMs: 20 }] }),
    session: { up: true, sinceMs: NOW - 600_000, rttMs: 1, offsetMs: 0 }, listening: ['192.168.1.21:47950'],
    mirror: { showId: 'show1', rev: 482, appliedRev: 482, lagParts: 0, lastPartAgoMs: 100 },
    held: { osc: 1204, dmx: 380, timecode: 0, ltcBlocks: 0, midi: 0, refused: 0, sinceMs: NOW - 600_000 },
    lastReclaim: { atWallMs: Date.UTC(2026, 9, 23, 21, 50, 2), by: 'peer', epoch: 7 },
    ...o,
  });
  applyBackupStatus(st);
  setOwnReadiness(ready());
  setPageHolds({ osc: true, dmx: true, midi: true, audio: true }, 'standby', 7);
  return st;
}

beforeEach(() => { clearLog(); });
afterEach(() => {
  resetBackupGateForTest();
  resetBackupStoreForTest();
  resetBackupHooksForTest();
  uninstallBackupHost();
});

describe('get_backup_status', () => {
  it('is the one BACKUP tool, a read; no tool takes over, reclaims, switches BACKUP or reads the token', () => {
    expect(BACKUP_TOOLS.map((t) => t.name)).toEqual(['get_backup_status']);
    expect(isReadCall('get_backup_status', {})).toBe(true);
    const names = toolList(true).map((t) => t.name);
    expect(names).toContain('get_backup_status');
    expect(names.filter((n) => /backup|take_?over|reclaim|standby|token/i.test(n))).toEqual(['get_backup_status']);
  });

  it('outside the desktop app: off, not native; BACKUP off on this computer: off', async () => {
    expect((await call('get_backup_status')).value).toEqual({ on: false, native: false });
    installBackupHost({ enabled: false });
    applyBackupStatus(fakeStatus({ enabled: false, role: 'off' }));
    expect((await call('get_backup_status')).value).toEqual({ on: false });
    expect((await call('get_backup_status', { x: 1 })).value).toBe('unknown argument: x');
  });

  it('a STANDBY: this computer, the other one, the copy, the versions, the readiness — no token, no address, the name only in other.host', async () => {
    const st = standby();
    const v = (await call('get_backup_status')).value;
    expect(v).toMatchObject({
      on: true,
      thisComputer: { designation: 'BACKUP', role: 'standby', term: 3, armed: true, armedForSec: 412, inSync: true, watch: 'none', veto: '', standbyAudio: 'silent', held: { osc: 1204, dmx: 380, timecode: 0, midi: 0 }, tokenHint: '…EFGH' },
      other: { host: 'STAGE-A', designation: 'MAIN', role: 'live', version: '0.43.0', build: '160', heardAgoMs: 20, paths: 2, pageHz: 60 },
      copy: { by: 'this computer', sameShow: true, revisionLive: 482, revisionCopied: 482, songsReady: 18, songs: 18, bytesToGo: 0, analysisDiffers: 0 },
      versions: 'same', lastTakeover: null, lastReclaim: { at: '2026-10-23T21:50:02.000Z', by: 'peer' },
    });
    expect(v.readiness.find((r: { key: string }) => r.key === 'armed')).toEqual({ key: 'armed', tone: 'ok', text: 'ARMED — takes over after 3 s of quiet' });
    const text = JSON.stringify(v);
    expect(text).not.toContain(st.token);
    expect(text).not.toMatch(/2345|6789|ABCD/);
    expect(text).not.toMatch(/192\.168\.|169\.254\.|47950/);
    // the other computer's name: in other.host, and nowhere else
    expect(text.split('STAGE-A')).toHaveLength(2);
    expect(v.readiness.some((r: { text: string }) => /the LIVE computer|the other computer/.test(r.text))).toBe(true);
  });

  it('the LIVE computer: the copy is the other computer\'s, from what it reported', async () => {
    installBackupHost({ role: 'live', designation: 'MAIN', epoch: 7 });
    applyBackupStatus(fakeStatus({
      role: 'live', designation: 'MAIN', epoch: 7, term: 3, compat: 'same', session: { up: true, sinceMs: NOW - 60_000, rttMs: 1, offsetMs: 0 },
      peer: fakePeer({ role: 'standby', armed: false, readiness: ready({ appliedRev: 470, songsReady: 15, files: { left: 3, bytesLeft: 712 * 1048576 }, complete: false, analysisDiffers: ['a'] }) }),
      mirror: { showId: 'show1', rev: 482, appliedRev: 0, lagParts: 0, lastPartAgoMs: null },
    }));
    const v = (await call('get_backup_status')).value;
    expect(v.thisComputer).toMatchObject({ designation: 'MAIN', role: 'live', armed: false, armedForSec: null });
    expect(v.other).toMatchObject({ designation: 'BACKUP', role: 'standby', armed: false });
    expect(v.copy).toEqual({ by: 'the other computer', sameShow: true, revisionLive: 482, revisionCopied: 470, songsReady: 15, songs: 18, bytesToGo: 712 * 1048576, analysisDiffers: 1 });
    expect(JSON.stringify(v.readiness)).not.toContain('STAGE-B');
  });

  it('a read in the LOG: polled again and again it is one line, counting the calls', async () => {
    standby();
    for (let k = 0; k < 3; k++) await call('get_backup_status');
    expect(mcpLines()).toHaveLength(1);
    expect(mcpLines()[0]).toMatchObject({ level: 'info' });
    expect(mcpLines()[0].msg).toMatch(/^get_backup_status · \d+ ms ×3$/);
  });

  it('get_show_check carries the pair beside machine while BACKUP is on — without the readiness list', async () => {
    useProject.setState({ started: true, booted: true, loading: false });
    const report: ShowReport = {
      verdict: 'OK', checkedAt: Date.now(), deep: false, durationMs: 1, items: [], notChecked: [], checked: [], passed: 92, notApplicable: 0, factoryRoutes: 0,
      app: 'StruKture 0.43.0', platform: 'Windows', browser: false, hidden: false, show: 'Fixture',
    };
    publishShowReport(report, null);
    expect((await call('get_show_check')).value.backup).toBeUndefined();
    standby();
    publishShowReport({ ...report, checkedAt: Date.now() }, null);
    const v = (await call('get_show_check')).value;
    expect(v.backup).toMatchObject({ on: true, thisComputer: { role: 'standby' }, other: { designation: 'MAIN' } });
    expect(v.backup.readiness).toBeUndefined();
    expect(await backupForMcp({ readiness: false })).not.toHaveProperty('readiness');
    useShowCheck.setState({ report: null, chip: null });
    useProject.setState({ started: false });
  });
});

describe('on a STANDBY every model write is refused', () => {
  beforeEach(() => { E.cues.length = 0; });

  it('each write tool answers the one sentence, as an error and a warning line; nothing runs', async () => {
    standby();
    const writes = toolList().map((t) => t.name).filter((n) => !isReadCall(n, { x: 1 }) && n !== 'show' && n !== 'log' && n !== 'touchdesigner_open');
    expect(writes.length).toBeGreaterThan(30);
    expect(writes).toEqual(expect.arrayContaining(['add_cue', 'transport', 'set_route', 'set_setting', 'timecode_out', 'activate_song']));
    // TOUCHDESIGNER BRIDGE: every write (its status and inspect read; OPEN IN TOUCHDESIGNER only starts a program here)
    expect(writes).toEqual(expect.arrayContaining(['touchdesigner_scene', 'touchdesigner_add_scenes', 'touchdesigner_bind', 'touchdesigner_create_lanes', 'touchdesigner_shorten_lanes', 'touchdesigner_bake', 'touchdesigner_send_times', 'touchdesigner_thumbnail', 'touchdesigner_preview', 'touchdesigner_measure_latency', 'touchdesigner_remove_scene']));
    expect(writes.filter((n) => n.startsWith('touchdesigner_'))).toHaveLength(11);
    expect(toolList().map((t) => t.name).filter((n) => n.startsWith('touchdesigner_') && !isReadCall(n, { x: 1 }))).toHaveLength(12);
    for (const name of writes) {
      const r = await call(name, { x: 1 });
      expect([name, r.isError, r.text]).toEqual([name, true, STANDBY_REFUSAL]);
    }
    expect(E.cues).toHaveLength(0);
    const last = mcpLines().at(-1)!;
    expect(last.level).toBe('warn');
    expect(last.msg).toBe(`${writes.at(-1)} {"x":1} · refused: ${STANDBY_REFUSAL}`);
    // the sentence names no computer: get_backup_status does, in its own field
    expect(STANDBY_REFUSAL).toBe('this computer is STANDBY (BACKUP) — model writes go to the LIVE computer; get_backup_status says which one is LIVE');
  });

  it('a read, a view change and a LOG note still work; booting counts as STANDBY', async () => {
    standby();
    expect((await call('get_backup_status')).isError).toBe(false);
    expect((await call('log', { message: 'checking the BACKUP' })).isError).toBe(false);
    expect(logEntries().at(-1)).toMatchObject({ src: 'mcp', msg: 'checking the BACKUP' });
    expect((await call('show', { settings: 'backup' })).isError).toBe(false);
    // OPEN IN TOUCHDESIGNER only starts a program on this computer: it runs (and says why it cannot here), not refused
    expect((await call('touchdesigner_open', {})).text).not.toBe(STANDBY_REFUSAL);
    setPageHolds({}, 'boot', 0);
    expect((await call('add_cue', { t: 1 })).text).toBe(STANDBY_REFUSAL);
  });

  it('LIVE, or BACKUP off: writes go through, and on the LIVE computer each one reaches the copy (afterMcpWrite)', async () => {
    const after = vi.fn();
    hooks.afterMcpWrite = after;
    expect((await call('log', { message: 'no BACKUP here' })).isError).toBe(false);
    expect(after).not.toHaveBeenCalled();
    standby();
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 9);
    expect((await call('log', { message: 'LIVE now' })).isError).toBe(false);
    await call('get_backup_status');
    expect(after.mock.calls).toEqual([['log']]);
  });
});
