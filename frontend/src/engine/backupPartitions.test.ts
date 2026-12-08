/**
 * BACKUP STRUKTURE [0.43.0] — the project as partitions (§2.5): the keys a show has, a show cut and assembled again is the
 * show (minus layouts, activeSongId and savedAt), a hash moves with one edit only, and the LIVE computer's publisher
 * serialises only what a mark names — a song's edit is one `song:` partition and never its Notch profiles, the safety
 * poll is bounded and finds the edits no mark tells, nothing runs without a session, and the autosave's snapshot is
 * reused for the Notch profiles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { assemblePartitions, cutPartitions, hashText, partKeysFor, partText, PROJECT_WIDE_KEYS, songKey, notchKey, applyOrder, type PartKey } from './backupPartitions';
import { serializePartitions } from './projectApply';
import { serializeProject, useProject, type ProjectFile } from './project';
import { publishKeys, resetBackupMirrorForTest, safetyKeys, setShowIdForTest, startBackupMirror } from './backupMirror';
import { hooks, resetBackupHooksForTest } from './backupHooks';
import { resetBackupGateForTest, setPageHolds } from './backupGate';
import { applyBackupStatus, resetBackupStoreForTest } from './backupStore';
import { markProjectDirty } from './projectStore';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { useApp } from '@/store/app';
import { useSettings, defaultSettings } from '@/settings/settings';
import { useRouting } from './routing';
import { fakePeer, installBackupHost, uninstallBackupHost, type FakeBackupHost } from '@/test/backupTestKit';

const sha = (n: number) => n.toString(16).padEnd(64, 'c');
const idOf = (n: number) => `song_${sha(n).slice(0, 12)}`;

/** a show of `n` songs with every kind of song work, Notch profiles on song 1 */
function liveShow(n = 3): void {
  useSettings.getState().replace({ ...defaultSettings(), fps: '25', outDev: 'dev-x', midiOut: 'Port A' });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  useProject.setState({ name: 'Live show', started: true, path: '/Users/test/Documents/StruKture/Projects/Live show/Live show.struk' });
  for (let k = 1; k <= n; k++) {
    const i = useApp.getState().addSong({ name: `Song ${k}`, dur: 100 + k, bpm: 120 + k, nEv: 0, source: `C:/music/s${k}.wav`, id: idOf(k), fingerprint: { sha256: sha(k), size: 1000 * k, durationSec: 100 + k }, tcOffset: `01:0${k % 10}:00:00`, channel: k === 2 ? 'left' : undefined }, { activate: false });
    const d = songDataFor(useApp.getState().songs[i].id);
    d.notes = [{ id: `n${k}`, lane: 0, start: k, dur: 1, label: 'Hit', velocity: 0.8, curve: 'pluck', kf: [[0, 0, 'smooth'], [1, 1]] }];
    d.kfTracks = [{ id: `kt${k}`, name: 'Beam', addr: '/beam', color: '#7dd8ff', smooth: true, keys: [[0, 0], [8, 1, 'stepped']] }];
    d.cues = [{ id: `c${k}`, t: 12.5, name: 'GO', dept: 'lighting', notes: 'go', ...(k === 2 ? { color: '#ff007f', src: { kind: 'rb' as const, key: 'memloop:61000', ms: 61000, endMs: 69500, trimMs: 0, name: 'Loop A', dept: 'general' } } : {}) }];
    d.sections = [{ name: 'Intro', start: 0, end: 10, color: '#123456' } as never];
    d.sectionsEdited = k === 1;
    d.notchProfiles = k === 1 ? [{ schema: 'x', source: { file: 'a.dfx' }, compositions: [], inspectedAt: 'now', warnings: [] } as never] : [];
    d.lightactPresets = k === 2 ? [{ id: 'p1', projectPath: 'C:/la/show.la', breadcrumb: 'a', rows: [], excludedTrackIds: [], holdToLayerEnd: false, errorTarget: 0.01, updatedAt: 'now', destination: {} } as never] : [];
  }
  E.lanes.push({ name: 'Extra', color: '#5b9bd5' });
}

const strip = (f: ProjectFile) => {
  const c = JSON.parse(JSON.stringify(f)) as ProjectFile;
  delete (c.strukture as Partial<ProjectFile['strukture']>).layouts;
  c.strukture.activeSongId = null;
  c.strukture.savedAt = '';
  return c;
};

beforeEach(() => { liveShow(); });

describe('partitions of a show', () => {
  it('has meta, the set list, a song and a Notch partition per song and the eleven project-wide keys', () => {
    const keys = partKeysFor(serializeProject());
    expect(keys).toEqual(['meta', 'setlist', songKey(idOf(1)), songKey(idOf(2)), songKey(idOf(3)), notchKey(idOf(1)), notchKey(idOf(2)), notchKey(idOf(3)), ...PROJECT_WIDE_KEYS]);
    expect(PROJECT_WIDE_KEYS).toHaveLength(11);
  });

  it('a show cut into partitions and assembled again is the show, minus layouts, activeSongId and savedAt', () => {
    const file = serializeProject();
    const back = assemblePartitions(cutPartitions(file), 'ignored');
    expect(JSON.stringify(strip(back))).toBe(JSON.stringify(strip(file)));
  });

  it('serialising only some partitions gives what cutting the whole show gives', () => {
    const all = new Set(partKeysFor(serializeProject()));
    const cut = cutPartitions(serializeProject(), all);
    const own = serializePartitions(all);
    expect([...own.keys()].sort()).toEqual([...cut.keys()].sort());
    for (const k of all) expect(partText(own.get(k))).toBe(partText(cut.get(k)));
  });

  it('a hash is stable, and one edit moves only its own partition', () => {
    const before = new Map([...cutPartitions(serializeProject())].map(([k, v]) => [k, hashText(partText(v))]));
    const again = new Map([...cutPartitions(serializeProject())].map(([k, v]) => [k, hashText(partText(v))]));
    expect(again).toEqual(before);
    songDataFor(idOf(2)).cues[0].name = 'GO 2';
    const after = new Map([...cutPartitions(serializeProject())].map(([k, v]) => [k, hashText(partText(v))]));
    expect([...after].filter(([k, h]) => before.get(k) !== h).map(([k]) => k)).toEqual([songKey(idOf(2))]);
    expect(hashText('abc')).toMatch(/^[0-9a-f]{16}-3$/);
  });

  it('applies settings first, then the set list, the songs and the Notch profiles, then the rest', () => {
    expect(applyOrder(['moods', notchKey('a'), songKey('b'), 'setlist', 'mappings', 'settings', songKey('a'), 'meta'] as PartKey[]))
      .toEqual(['settings', 'meta', 'setlist', songKey('b'), songKey('a'), notchKey('a'), 'mappings', 'moods']);
  });
});

describe('the LIVE computer publishes what changed', () => {
  let host: FakeBackupHost;
  let stop: (() => void) | null = null;
  const published = () => host.out('publish') as unknown as { parts: { key: string; hash: string; text: string }[] | null; table: Record<string, string>; rev: number; full: boolean }[];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'] });
    host = installBackupHost({ role: 'live', epoch: 3, peer: {} });
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 3);
    applyBackupStatus(host.status);
    setShowIdForTest('show-1');
    stop = startBackupMirror();
  });
  afterEach(() => {
    stop?.(); stop = null;
    resetBackupMirrorForTest(); resetBackupHooksForTest(); resetBackupGateForTest(); resetBackupStoreForTest();
    uninstallBackupHost();
    vi.useRealTimers();
  });

  it('a song mark serialises that song only — never its Notch profiles — 250 ms after the last mark', async () => {
    setActiveSong(idOf(1));                                     // (routing pins its unset routes to the song: a change of its own)
    await vi.advanceTimersByTimeAsync(300);
    publishKeys(new Set(partKeysFor(serializeProject())));      // the table, as a session's start makes it
    host.sent.length = 0;
    let notchReads = 0;
    const d = songDataFor(idOf(1));
    let profiles = d.notchProfiles;
    Object.defineProperty(d, 'notchProfiles', { configurable: true, get: () => { notchReads++; return profiles; }, set: (v) => { profiles = v; } });
    d.notes[0].label = 'Edited';
    markProjectDirty('song');
    await vi.advanceTimersByTimeAsync(200);
    expect(published()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(100);
    const sent = published();
    expect(sent).toHaveLength(1);
    expect(sent[0].parts!.map((p) => p.key)).toEqual([songKey(idOf(1))]);
    expect(Object.keys(sent[0].table)).toContain(notchKey(idOf(1)));
    expect(notchReads).toBe(0);
  });

  it('continuous marks publish at least every 2 s', async () => {
    publishKeys(new Set(partKeysFor(serializeProject())));
    host.sent.length = 0;
    setActiveSong(idOf(2));
    for (let t = 0; t < 2100; t += 100) { songDataFor(idOf(2)).notes[0].start = t; markProjectDirty('song'); await vi.advanceTimersByTimeAsync(100); }
    expect(published().length).toBeGreaterThanOrEqual(1);
  });

  it('the safety poll looks at three song partitions at most and finds the edits no mark tells (CURVE LAB, ADD destination)', async () => {
    liveShow(8);
    setShowIdForTest('show-1');
    setActiveSong(idOf(4));
    const keys = safetyKeys(true, performance.now());
    expect([...keys].filter((k) => k.startsWith('song:'))).toHaveLength(3);
    expect([...keys].filter((k) => k.startsWith('notch:'))).toHaveLength(0);   // X38: not while playing
    publishKeys(new Set(partKeysFor(serializeProject())));
    host.sent.length = 0;
    E.laneCfg.Extra = { curve: 'pluck' } as never;              // CURVE LAB writes laneCfg with no mark
    useSettings.getState().addDest();                           // ADD destination marks nothing either
    await vi.advanceTimersByTimeAsync(3000);
    const keysSent = published().flatMap((m) => (m.parts ?? []).map((p) => p.key));
    expect(keysSent).toEqual(expect.arrayContaining(['laneCfg', 'settings']));
  });

  it('nothing is published without a session', async () => {
    applyBackupStatus({ ...host.status, session: { up: false, sinceMs: null, rttMs: null, offsetMs: null } });
    host.sent.length = 0;
    useRouting.getState().mappings[0].addr = '/no/session';
    markProjectDirty('project');
    await vi.advanceTimersByTimeAsync(6000);
    expect(published()).toHaveLength(0);
  });

  it('the autosave snapshot gives the Notch profiles (cut, not serialised again)', async () => {
    publishKeys(new Set(partKeysFor(serializeProject())));
    host.sent.length = 0;
    setActiveSong(idOf(1));
    songDataFor(idOf(1)).notchProfiles = [{ schema: 'y', source: { file: 'b.dfx' }, compositions: [], inspectedAt: 'later', warnings: [] } as never];
    markProjectDirty('song');
    await vi.advanceTimersByTimeAsync(300);
    expect(published().flatMap((m) => (m.parts ?? []).map((p) => p.key))).not.toContain(notchKey(idOf(1)));
    const snapshot = serializeProject();
    let notchReads = 0;
    const d = songDataFor(idOf(1));
    const profiles = d.notchProfiles;
    Object.defineProperty(d, 'notchProfiles', { configurable: true, get: () => { notchReads++; return profiles; } });
    hooks.onSerialized(snapshot);
    const notch = published().flatMap((m) => m.parts ?? []).find((p) => p.key === notchKey(idOf(1)));
    expect(notch && JSON.parse(notch.text).notchProfiles[0].schema).toBe('y');
    expect(notchReads).toBe(0);
  });

  it('every publish carries the whole table, and a part over 512 KiB goes in chunks', () => {
    songDataFor(idOf(3)).notchProfiles = [{ schema: 'big', source: { file: 'x' }, compositions: [], inspectedAt: 'x'.repeat(600 * 1024), warnings: [] } as never];
    publishKeys(new Set(partKeysFor(serializeProject())), { full: true });
    const sent = host.out('publish') as unknown as { parts: unknown[] | null; chunk?: { key: string; i: number; n: number; data: string }; table: Record<string, string>; full: boolean }[];
    const chunks = sent.filter((m) => m.chunk);
    expect(chunks.map((m) => m.chunk!.i)).toEqual([0, 1]);
    expect(chunks.map((m) => m.chunk!.data).join('').length).toBeGreaterThan(600 * 1024);
    expect(sent.every((m) => Object.keys(m.table).length === partKeysFor(serializeProject()).length && m.full)).toBe(true);
    void fakePeer;
  });
});
