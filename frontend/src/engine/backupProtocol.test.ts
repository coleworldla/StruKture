/**
 * BACKUP STRUKTURE [0.43.0] — the page ↔ native contract: the status keys against the host's golden file (both ways,
 * an object the golden leaves null or an array it leaves empty standing for its own keys), the port rule (Unreal's and
 * the other programs' ports refused, never the BACKUP's own default pair — X23), the holds a status implies (X1).
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { BACKUP_DEFAULT_TCP_PORT, BACKUP_DEFAULT_UDP_PORT, BACKUP_STATUS_KEYS, backupPortProblem, backupStatusKeyPaths, backupTokenFrom, holdsFromStatus, maskUnrealToken, pageRoleOf } from './backupProtocol';
import { fakePeer, fakeStatus } from '@/test/backupTestKit';

const GOLDEN = resolve(process.cwd(), '..', 'scripts/tests/backup_status.json');

describe('the status keys', () => {
  it('a status with every member filled has exactly BACKUP_STATUS_KEYS', () => {
    const st = fakeStatus({
      peer: fakePeer(), lastTakeover: { atWallMs: 1, cause: 'quiet', fromHost: 'A', epoch: 4 }, lastReclaim: { atWallMs: 2, by: 'peer', epoch: 5 },
      witness: { sources: [{ kind: 'djlink', isPeer: false, ageMs: 10 }], artnetTc: '', showAdapters: [], sn: 1 },
      events: [{ seq: 1, atWallMs: 1, level: 'info', code: 'paired' }],
    });
    expect([...new Set(backupStatusKeyPaths(st))].sort()).toEqual([...BACKUP_STATUS_KEYS].sort());
  });

  it.skipIf(!existsSync(GOLDEN))('equal the golden scripts/tests/backup_status.json both ways', () => {
    const golden = JSON.parse(readFileSync(GOLDEN, 'utf8')) as Record<string, unknown>;
    const paths = new Set(backupStatusKeyPaths(golden));
    // every key the host writes is one the page knows
    expect([...paths].filter((p) => !BACKUP_STATUS_KEYS.includes(p))).toEqual([]);
    // every key the page knows is written, but under an object the golden leaves null or an array it leaves empty
    const at = (p: string): unknown => p.replace(/\[\]/g, '').split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, unknown>)[k] : Array.isArray(o) ? (o[0] as Record<string, unknown> | undefined)?.[k] : undefined), golden);
    const unwritten = BACKUP_STATUS_KEYS.filter((p) => !paths.has(p)).filter((p) => {
      const parent = p.slice(0, Math.max(0, p.lastIndexOf('.')));
      const v = parent ? at(parent) : golden;
      return v !== null && !(Array.isArray(v) && v.length === 0);
    });
    expect(unwritten).toEqual([]);
  });
});

describe('backupPortProblem (X23)', () => {
  it('the BACKUP\'s own default pair is never refused', () => {
    expect(backupPortProblem(BACKUP_DEFAULT_TCP_PORT)).toBe('');
    expect(backupPortProblem(BACKUP_DEFAULT_UDP_PORT)).toBe('');
    expect(BACKUP_DEFAULT_UDP_PORT).toBe(47959);
  });

  it('refuses the UNREAL BRIDGE\'s two ports and every port of the UNREAL table', () => {
    expect(backupPortProblem(47930)).toBe('the UNREAL BRIDGE uses 47930 and 47939');
    expect(backupPortProblem(47939)).toBe('the UNREAL BRIDGE uses 47930 and 47939');
    for (const p of [47410, 47419, 47420, 47429, 47440, 47449, 47910, 8000, 30010, 30020, 41000, 41003, 6454, 50000, 50002, 12523, 51337, 8722]) expect([p, backupPortProblem(p)]).toEqual([p, expect.stringMatching(/uses/)]);
  });

  it('checks the heartbeat\'s port 9 above too, and the range', () => {
    expect(backupPortProblem(47901)).toBe('the heartbeat would take 47910, and the NOTCH BRIDGE uses 47910');
    expect(backupPortProblem(47921)).toMatch(/^the heartbeat would take 47930/);
    // SHOTZ BRIDGE [0.51.0]: its 47970, as the port and as the heartbeat's (port + 9)
    expect(backupPortProblem(47970)).toBe('the SHOTZ BRIDGE uses 47970 (47979 is kept for it)');
    expect(backupPortProblem(47961)).toBe('the heartbeat would take 47970, and the SHOTZ BRIDGE uses 47970 (47979 is kept for it)');
    expect(backupPortProblem(1023)).toMatch(/whole number/);
    expect(backupPortProblem(65530)).toMatch(/whole number/);
    expect(backupPortProblem(47.5)).toMatch(/whole number/);
    expect(backupPortProblem(48000)).toBe('');
  });
});

describe('the helpers', () => {
  it('a status\'s page holds: the network as native holds it, MIDI and audio with the role hold, audio open under STANDBY AUDIO LIVE', () => {
    const held = fakeStatus();
    expect(holdsFromStatus(held)).toEqual({ osc: true, dmx: true, midi: true, audio: true });
    expect(holdsFromStatus({ ...held, standbyAudio: 'live' })).toEqual({ osc: true, dmx: true, midi: true, audio: false });
    expect(holdsFromStatus({ ...held, holds: { ...held.holds, dmx: false, tail: true } }).dmx).toBe(false);   // a DMX tail
    expect(holdsFromStatus({ ...held, enabled: false })).toEqual({ osc: false, dmx: false, midi: false, audio: false });
  });

  it('boot and ambiguous hold like a STANDBY', () => {
    expect(['live', 'standby', 'boot', 'ambiguous', 'off', ''].map(pageRoleOf)).toEqual(['live', 'standby', 'standby', 'standby', 'off', 'off']);
  });

  it('a pasted token: dashes, spaces and case do not matter; half a token is none', () => {
    expect(backupTokenFrom(' test 2345-6789 abcd efgh ')).toBe('TEST-2345-6789-ABCD-EFGH');
    expect(backupTokenFrom('TEST-2345')).toBe('');
    expect(maskUnrealToken('TEST-2345-6789-ABCD-EFGH')).toBe('••••-••••-••••-••••-EFGH');
  });
});
