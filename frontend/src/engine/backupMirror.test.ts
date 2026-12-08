/**
 * BACKUP STRUKTURE [0.43.0] — the STANDBY's copy of the show (§2.5, §2.13): another show is gathered whole and opened
 * where the STANDBY keeps it, with the side copy of a file it would write over; batches of the same show apply in place,
 * in order, with `applied` carrying the hash received; a difference in the table asks for those parts and never reopens
 * the show while it plays; a whole show that arrives while it plays waits until it stops; a slip is put back from the
 * text received within one poll, and the undo history goes.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkSlips, onParts, onTable, resetBackupMirrorForTest, mirrorStateForTest, showPathFor, sideCopyOnce, startBackupMirror } from './backupMirror';
import { resetBackupFilesForTest, startBackupFiles } from './backupFiles';
import { cutPartitions, hashText, notchKey, partText, songKey, type PartKey, type SongPart } from './backupPartitions';
import { emitInbox, hooks, resetBackupHooksForTest } from './backupHooks';
import { resetBackupGateForTest, setPageHolds } from './backupGate';
import { applyBackupStatus, resetBackupStoreForTest } from './backupStore';
import { loadProject, newProject, onShowOpened, serializeProject, useProject, type ProjectFile } from './project';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { pushUndo, undoDepth } from './notes';
import { useTransport } from './clock';
import { useApp } from '@/store/app';
import { useSettings, defaultSettings } from '@/settings/settings';
import { fs, setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { setBackupMachine, usePrefs } from '@/persist/prefs';
import { captureOverlay, resetBackupOverlayForTest } from './backupOverlay';
import { libraryIndex, useLibrary } from './libraryStore';
import { logEntries } from '@/log/log';
import { installBackupHost, settle, uninstallBackupHost, type FakeBackupHost } from '@/test/backupTestKit';
import type { InboxTp } from './backupProtocol';

const HOME = '/Users/test/Documents/StruKture';
const sha = (n: number) => n.toString(16).padEnd(64, 'd');
const idOf = (n: number) => `song_${sha(n).slice(0, 12)}`;

/** the LIVE computer's show, as its partitions */
function liveShow(name = 'Friday show', nums = [1, 2]): Map<PartKey, unknown> {
  useSettings.getState().replace({ ...defaultSettings(), fps: '25' });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  useProject.setState({ name, started: true });
  for (const k of nums) {
    const i = useApp.getState().addSong({ name: `Song ${k}`, dur: 100, bpm: 120, nEv: 0, source: `C:/main/s${k}.wav`, id: idOf(k), fingerprint: { sha256: sha(k), size: 10, durationSec: 100 } }, { activate: false });
    const d = songDataFor(useApp.getState().songs[i].id);
    d.notes = [{ id: `n${k}`, lane: 0, start: k, dur: 1, label: `Note ${k}`, velocity: 0.8, curve: 'pluck' }];
    d.cues = [{ id: `c${k}`, t: 4, name: 'GO', dept: 'lighting', notes: '' }];
  }
  const parts = cutPartitions(JSON.parse(JSON.stringify(serializeProject())) as ProjectFile);
  return new Map([...parts].map(([k, v]) => [k, JSON.parse(partText(v))]));
}

let urls = new Map<string, string>();
let n = 0;
/** the parts as native serves them (each a file on its route) */
function serve(parts: Map<PartKey, unknown>, keys: Iterable<PartKey>, full: boolean, rev: number) {
  return {
    kind: 'parts' as const,
    parts: [...keys].map((key) => {
      const text = partText(parts.get(key));
      const url = `part://${++n}`;
      urls.set(url, text);
      return { key, hash: hashText(text), rev, full, url, bytes: text.length };
    }),
  };
}
const tableOf = (show: string, rev: number, parts: Map<PartKey, unknown>) => ({ kind: 'table' as const, show, rev, hashes: Object.fromEntries([...parts].map(([k, v]) => [k, hashText(partText(v))])) });

let host: FakeBackupHost;
let stops: (() => void)[] = [];
let opened: string[] = [];

beforeAll(async () => {
  await import('./songs');
  await import('./gateRuntime');
  await import('./laneCapture');
  await import('./timecode');
}, 60000);

beforeEach(async () => {
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ home: HOME, recent: [], lastProject: '', backupMachine: null, backupLastShow: null });
  useLibrary.setState({ entries: [], scannedAt: 0 });
  urls = new Map();
  vi.stubGlobal('fetch', async (url: string) => {
    const text = urls.get(url);
    return { ok: text !== undefined, status: text === undefined ? 404 : 200, text: async () => text ?? '', json: async () => JSON.parse(text ?? 'null') } as Response;
  });
  host = installBackupHost({ role: 'standby', designation: 'BACKUP', epoch: 4, peer: { designation: 'MAIN', role: 'live' } });
  setPageHolds({ osc: true, dmx: true, midi: true, audio: true }, 'standby', 4);
  applyBackupStatus(host.status);
  opened = [];
  stops = [onShowOpened((s) => { opened.push(s.showId ?? s.path); })];
});

afterEach(() => {
  for (const s of stops) s();
  stops = [];
  useTransport.setState({ playing: false });
  resetBackupMirrorForTest(); resetBackupFilesForTest(); resetBackupHooksForTest(); resetBackupGateForTest(); resetBackupStoreForTest(); resetBackupOverlayForTest();
  uninstallBackupHost();
  vi.unstubAllGlobals();
});

/** a STANDBY with an empty workspace, its copy started */
async function standby(): Promise<void> {
  await newProject();
  opened = [];
  stops.push(startBackupMirror(), startBackupFiles());
}

/** the whole show arrives (its table, then every part as `full`) and is opened */
async function fullSyncOf(parts: Map<PartKey, unknown>, show = 'show-A', rev = 7): Promise<void> {
  onTable(tableOf(show, rev, parts));
  await onParts(serve(parts, parts.keys(), true, rev));
  await settle(10);
}

describe('another show', () => {
  it('is gathered whole and opened where the BACKUP keeps it, with the side copy of the file it would write over', async () => {
    const parts = liveShow('Friday show');
    await standby();
    const path = await showPathFor('show-A', 'Friday show');
    expect(path).toBe(`${HOME}/Backup/Show/Friday show/Friday show.struk`);
    await fs().writeText(path, JSON.stringify({ old: 'this computer\'s own copy' }));
    await fullSyncOf(parts);
    expect(opened).toEqual(['show-A']);
    expect(useProject.getState()).toMatchObject({ path, name: 'Friday show' });
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([idOf(1), idOf(2)]);
    expect(songDataFor(idOf(2)).notes[0].label).toBe('Note 2');
    const copies = (await fs().list(`${HOME}/Backup/Show/Friday show`)).filter((e) => /before-sync/.test(e.name));
    expect(copies.map((e) => e.name)).toEqual([expect.stringMatching(/^Friday show\.before-sync-\d{8}-\d{6}\.struk$/)]);
    expect(await fs().readText(copies[0].path)).toContain('this computer\'s own copy');
    // once a run: the next write over it keeps no other copy
    expect(await sideCopyOnce(path, [{ key: 'meta', text: '{"name":"x"}' }])).toBeNull();
    expect(logEntries().some((e) => e.src === 'backup' && /kept this computer's own copy as "Friday show\.before-sync-/.test(e.msg))).toBe(true);
    // every part is applied with the hash it arrived with
    const applied = host.out('applied').flatMap((m) => (m as unknown as { parts: { key: string; hash: string; ok: boolean }[] }).parts);
    const table = tableOf('show-A', 7, parts).hashes;
    expect(applied.length).toBe(Object.keys(table).length);
    for (const a of applied) expect(a).toMatchObject({ ok: true, hash: table[a.key] });
    expect(mirrorStateForTest()).toMatchObject({ showId: 'show-A', appliedRev: 7 });
  });

  it('whose first parts land before its table is gathered whole — never applied in place over the show this computer has', async () => {
    const A = liveShow('Show A');
    const B = liveShow('Show B', [3, 4]);
    await standby();
    await fullSyncOf(A, 'show-A', 7);
    expect(opened).toEqual(['show-A']);
    // the LIVE computer opens show B: native posts each of its parts at its end, the table after the batch
    await onParts(serve(B, ['meta', 'setlist'], true, 1));
    await settle(10);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([idOf(1), idOf(2)]);
    expect(useProject.getState().name).toBe('Show A');
    expect(mirrorStateForTest().showId).toBe('show-A');
    // its table and the rest of it: the whole show opens
    onTable(tableOf('show-B', 1, B));
    await onParts(serve(B, [...B.keys()].filter((k) => k !== 'meta' && k !== 'setlist'), true, 1));
    await settle(10);
    expect(opened).toEqual(['show-A', 'show-B']);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([idOf(3), idOf(4)]);
    expect(useProject.getState().name).toBe('Show B');
  });

  it('a quiet save that falls due while another show opens writes that show into its own file, never into the one before', async () => {
    let slow = false;
    // opening show B here takes longer than the quiet save's 2 s (its folder is slow to answer)
    class SlowStore extends MemoryFileStore {
      async stat(p: string) {
        if (slow && p.includes('Show B')) await new Promise((r) => setTimeout(r, 2500));
        return super.stat(p);
      }
    }
    setFileStore(new SlowStore());
    const A = liveShow('Show A');
    const B = liveShow('Show B', [3, 4]);
    await standby();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      onTable(tableOf('show-A', 7, A));
      await onParts(serve(A, A.keys(), true, 7));
      await vi.advanceTimersByTimeAsync(2500);                  // show A opened and quietly saved
      const pathA = useProject.getState().path;
      // an edit of A applied in place arms the next quiet save
      (A.get(songKey(idOf(1))) as SongPart).notes[0].label = 'Edited';
      onTable(tableOf('show-A', 8, A));
      await onParts(serve(A, [songKey(idOf(1))], false, 8));
      await vi.advanceTimersByTimeAsync(10);
      // the LIVE computer opens show B within those 2 s
      slow = true;
      onTable(tableOf('show-B', 1, B));
      const pending = onParts(serve(B, B.keys(), true, 1));
      await vi.advanceTimersByTimeAsync(3000);
      slow = false;
      await vi.advanceTimersByTimeAsync(5000);
      await pending;
      await vi.advanceTimersByTimeAsync(5000);
      const pathB = await showPathFor('show-B', 'Show B');
      expect(opened).toEqual(['show-A', 'show-B']);
      expect(useProject.getState().path).toBe(pathB);
      expect(await fs().readText(pathA)).not.toContain(idOf(3));
      expect(await fs().readText(pathB)).toContain(idOf(3));
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the LIVE computer\'s song ids as they are and never re-keys a song folder of this computer', async () => {
    // the LIVE computer kept a stored id that does not name the song's bytes (its re-key was held back there)
    useSettings.getState().replace({ ...defaultSettings(), fps: '25' });
    useApp.setState({ songs: [], activeSong: 0 });
    allSongData().clear();
    useProject.setState({ name: 'Legacy show', started: true });
    useApp.getState().addSong({ name: 'Old', dur: 100, bpm: 120, nEv: 0, source: 'C:/main/old.wav', id: 'song_1_legacy', fingerprint: { sha256: sha(1), size: 10, durationSec: 100 } }, { activate: false });
    const parts = new Map([...cutPartitions(JSON.parse(JSON.stringify(serializeProject())) as ProjectFile)].map(([k, v]) => [k, JSON.parse(partText(v))] as [PartKey, unknown]));
    // this computer's library has the song's record under that id
    const rec = { v: 1, id: 'song_1_legacy', title: 'Old', fingerprint: { sha256: sha(1), size: 10, durationSec: 100 }, audio: { path: `${HOME}/Audio/old.wav`, name: 'old.wav' }, tcOffset: '00:00:00:00', bpm: 100, notes: [], kfTracks: [], cues: [], seeded: false, savedAt: 'then' };
    const recPath = `${HOME}/Songs/Old/song.json`;
    await fs().writeText(recPath, JSON.stringify(rec));
    const before = await fs().readText(recPath);
    await libraryIndex(true);
    await standby();
    await fullSyncOf(parts);
    expect(opened).toEqual(['show-A']);
    expect(useApp.getState().songs.map((s) => s.id)).toEqual(['song_1_legacy']);
    expect(await fs().readText(recPath)).toBe(before);
  });

  it('a returning MAIN keeps the copy where its own show is when the show id is its last one', async () => {
    host.status.designation = 'MAIN';
    applyBackupStatus(host.status);
    usePrefs.setState({ backupLastShow: { showId: 'show-A', path: `${HOME}/Projects/Mine/Mine.struk` } });
    expect(await showPathFor('show-A', 'Friday show')).toBe(`${HOME}/Projects/Mine/Mine.struk`);
    expect(await showPathFor('show-B', 'Friday show')).toBe(`${HOME}/Projects/Friday show/Friday show.struk`);
  });

  it('that arrives while this computer plays the LIVE song waits until it stops', async () => {
    const parts = liveShow('Saturday show');
    await standby();
    // this computer's own show holds the LIVE song (it follows it)
    useApp.getState().addSong({ name: 'Song 1', dur: 100, bpm: 120, nEv: 0, source: 'C:/x.wav', id: idOf(1) }, { activate: false });
    emitInbox({ kind: 'tp', s: idOf(1), sw: '', nx: '', pl: 1, p: 3, g: 3, h: 0, r: 1, rv: 100, lo: 0, la: null, lb: null, d: 100, rd: 1, atMono: 1 } as InboxTp);
    useTransport.setState({ playing: true });
    await fullSyncOf(parts, 'show-B', 3);
    expect(opened).toEqual([]);
    expect(mirrorStateForTest().waitingFull).toBe(true);
    useTransport.setState({ playing: false });
    await settle(10);
    expect(opened).toEqual(['show-B']);
    expect(mirrorStateForTest().waitingFull).toBe(false);
  });
});

describe('the show id (X2)', () => {
  it('is \'\' with no show open, the LIVE computer\'s after a full sync, and a takeover keeps it and goes on from the revision applied', async () => {
    const parts = liveShow();
    await standby();
    expect(hooks.show!().id).toBe('');
    await fullSyncOf(parts, 'show-A', 7);
    expect(hooks.show!()).toMatchObject({ id: 'show-A', rev: 7, name: 'Friday show' });
    host.sent.length = 0;
    // this computer takes over: LIVE, its session up
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 6);
    applyBackupStatus({ ...host.status, role: 'live', epoch: 6 });
    const show = hooks.show!();
    expect(show.id).toBe('show-A');
    expect(show.rev).toBeGreaterThanOrEqual(7);
    const table = host.out('publish').at(-1) as unknown as { show: string; parts: unknown; table: Record<string, string> };
    expect(table).toMatchObject({ show: 'show-A', parts: null });
    expect(Object.keys(table.table)).toEqual(expect.arrayContaining(['meta', 'setlist', songKey(idOf(1)), 'settings']));
  });

  it('a takeover while the transport runs serialises no Notch profiles: the table carries the hashes applied (X38)', async () => {
    const parts = liveShow();
    await standby();
    await fullSyncOf(parts, 'show-A', 7);
    let reads = 0;
    for (const id of [idOf(1), idOf(2)]) {
      const d = songDataFor(id);
      let v = d.notchProfiles;
      Object.defineProperty(d, 'notchProfiles', { configurable: true, enumerable: true, get() { reads++; return v; }, set(x) { v = x; } });
    }
    useTransport.setState({ playing: true });
    host.sent.length = 0;
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 6);
    applyBackupStatus({ ...host.status, role: 'live', epoch: 6 });
    expect(reads).toBe(0);
    const table = (host.out('publish').at(-1) as unknown as { table: Record<string, string> }).table;
    const sent = tableOf('show-A', 7, parts).hashes;
    expect(table[notchKey(idOf(1))]).toBe(sent[notchKey(idOf(1))]);
    expect(table[songKey(idOf(1))]).toBeTruthy();
  });

  it('the STANDBY\'s ask for every part while the transport runs serialises no Notch profiles at the ask; the ask after the stop has them at once (X38)', async () => {
    const parts = liveShow();
    await standby();
    await fullSyncOf(parts, 'show-A', 7);
    let reads = 0;
    for (const id of [idOf(1), idOf(2)]) {
      const d = songDataFor(id);
      let v = d.notchProfiles;
      Object.defineProperty(d, 'notchProfiles', { configurable: true, enumerable: true, get() { reads++; return v; }, set(x) { v = x; } });
    }
    useTransport.setState({ playing: true });
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 6);
    applyBackupStatus({ ...host.status, role: 'live', epoch: 6 });
    host.sent.length = 0;
    // the other computer, now STANDBY (what it applied cleared at its demotion), asks for every key of the table; this
    // computer's native kept nothing as LIVE yet, so the ask reaches the page — for parts, and for the whole show
    const published = () => host.out('publish').flatMap((m) => ((m as unknown as { parts: { key: string }[] | null }).parts ?? []).map((p) => p.key));
    emitInbox({ kind: 'request', request: { kind: 'parts', keys: [...parts.keys()] } } as never);
    emitInbox({ kind: 'request', request: { kind: 'full' } } as never);
    expect(reads).toBe(0);
    expect(published().filter((k) => k.startsWith('notch:'))).toEqual([]);
    expect(published()).toEqual(expect.arrayContaining(['meta', 'setlist', songKey(idOf(1)), songKey(idOf(2))]));
    // stopped: the STANDBY's next ask has them
    useTransport.setState({ playing: false });
    host.sent.length = 0;
    emitInbox({ kind: 'request', request: { kind: 'parts', keys: [notchKey(idOf(1)), notchKey(idOf(2))] } } as never);
    expect(published()).toEqual([notchKey(idOf(1)), notchKey(idOf(2))]);
  });

  it('a takeover mid-song: a returning MAIN that asks for the whole show while this computer plays gets every part — its Notch ones one every 500 ms, never withheld — and opens it in step (X38) [0.43.0 review, R3-P1]', async () => {
    const parts = liveShow('Friday show', [1, 2, 3]);
    await standby();
    await fullSyncOf(parts, 'show-A', 7);
    // this computer took over mid-song
    useTransport.setState({ playing: true });
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 6);
    applyBackupStatus({ ...host.status, role: 'live', epoch: 6 });
    host.sent.length = 0;
    type Publish = { rev: number; show: string; full: boolean; table: Record<string, string>; parts: { key: string; text: string }[] | null };
    const publishes = () => host.out('publish') as unknown as Publish[];
    const sent = new Map<string, string>();
    const take = () => { for (const m of publishes()) for (const p of m.parts ?? []) sent.set(p.key, p.text); };
    const notchSent = () => [...sent.keys()].filter((k) => k.startsWith('notch:'));
    const notch = [1, 2, 3].map((k) => notchKey(idOf(k)));
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      // the restarted MAIN (no show open) asks for the whole show, then for what it still lacks
      emitInbox({ kind: 'request', request: { kind: 'full' } } as never);
      take();
      expect(notchSent()).toEqual([]);                    // never all at the instant
      expect(sent.has('setlist') && sent.has(songKey(idOf(3)))).toBe(true);
      emitInbox({ kind: 'request', request: { kind: 'parts', keys: notch } } as never);
      for (let i = 1; i <= notch.length; i++) {
        await vi.advanceTimersByTimeAsync(500);
        take();
        expect(notchSent()).toHaveLength(i);               // one at a time, every 500 ms
      }
      await vi.advanceTimersByTimeAsync(2000);
      take();
    } finally {
      vi.useRealTimers();
    }
    expect(useTransport.getState().playing).toBe(true);
    const last = publishes().at(-1)!;
    expect([...sent.keys()].sort()).toEqual(Object.keys(last.table).sort());
    for (const [k, text] of sent) expect(hashText(text)).toBe(last.table[k]);
    // the MAIN's page with what it was given, as native relays each publish (its parts, then its table): a STANDBY with no
    // show open gathers the whole show — the `full` batch, then each Notch part on its own — opens it and reaches the
    // table's revision
    const relayed = publishes();
    for (const s of stops.splice(1)) s();
    resetBackupMirrorForTest(); resetBackupFilesForTest();
    useTransport.setState({ playing: false });
    host.status.designation = 'MAIN';
    setPageHolds({ osc: true, dmx: true, midi: true, audio: true }, 'standby', 6);
    applyBackupStatus({ ...host.status, role: 'standby', epoch: 6 });
    await standby();
    onTable({ kind: 'table', show: last.show, rev: relayed[0].rev, hashes: relayed[0].table } as never);
    for (const m of relayed) {
      if (m.parts?.length) {
        await onParts({
          kind: 'parts',
          parts: m.parts.map(({ key, text }) => { const url = `part://${++n}`; urls.set(url, text); return { key, hash: hashText(text), rev: m.rev, full: m.full, url, bytes: text.length }; }),
        } as never);
      }
      onTable({ kind: 'table', show: m.show, rev: m.rev, hashes: m.table } as never);
      await settle(4);
    }
    await settle(10);
    expect(opened).toEqual(['show-A']);
    expect(mirrorStateForTest()).toMatchObject({ showId: 'show-A', appliedRev: last.rev, pendingFull: 0 });
    expect(songDataFor(idOf(3)).notes[0].label).toBe('Note 3');
  });
});

describe('the LIVE computer', () => {
  /** this computer LIVE with show A open, the STANDBY paired */
  function liveWithShowA(): void {
    host = installBackupHost({ role: 'live', designation: 'MAIN', epoch: 4, peer: { designation: 'BACKUP', role: 'standby', armed: true } });
    setPageHolds({ osc: false, dmx: false, midi: false, audio: false }, 'live', 4);
    applyBackupStatus(host.status);
    liveShow('Show A');
    useProject.setState({ path: `${HOME}/Projects/Show A/Show A.struk`, started: true, loading: false });
  }

  it('publishes nothing while a show opens: a half-loaded workspace never goes out under the show id before it', async () => {
    liveWithShowA();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    try {
      stops.push(startBackupMirror());
      vi.advanceTimersByTime(3100);
      expect(host.out('publish').length).toBeGreaterThan(0);
      host.sent.length = 0;
      // loadProject of another show: loading, the workspace reset, the new show's id not made yet
      useProject.setState({ loading: true });
      useApp.setState({ songs: [], activeSong: 0 });
      vi.advanceTimersByTime(6100);
      expect(host.out('publish')).toEqual([]);
    } finally {
      vi.useRealTimers();
      useProject.setState({ loading: false });
    }
  });

  it('File › New gives the push a new show id, never \'\' (that reads as a show lost), and nothing goes out until a show is open', async () => {
    liveWithShowA();
    stops.push(startBackupMirror());
    const before = hooks.show!().id;
    expect(before).not.toBe('');
    await newProject();
    const after = hooks.show!().id;
    expect(after).not.toBe('');
    expect(after).not.toBe(before);
    host.sent.length = 0;
    emitInbox({ kind: 'request', request: { kind: 'full' } } as never);
    expect(host.out('publish')).toEqual([]);
  });
});

describe('the same show', () => {
  it('a change in the table asks for those parts only; they apply in place, in order, and never reopen the show while it plays', async () => {
    const parts = liveShow();
    await standby();
    await fullSyncOf(parts);
    opened = [];
    host.sent.length = 0;
    useTransport.setState({ playing: true });
    const song = parts.get(songKey(idOf(2))) as SongPart;
    song.notes[0].label = 'Changed on the LIVE computer';
    (parts.get('setlist') as { songs: unknown[] }).songs.reverse();
    onTable(tableOf('show-A', 8, parts));
    const asked = host.out('request').map((m) => (m as unknown as { request: { kind: string; keys: string[] } }).request);
    expect(asked).toEqual([{ kind: 'parts', keys: expect.arrayContaining(['setlist', songKey(idOf(2))]) }]);
    expect(asked[0].keys).toHaveLength(2);
    await onParts(serve(parts, [songKey(idOf(2)), 'setlist'], false, 8));
    await settle(4);
    expect(opened).toEqual([]);
    expect(songDataFor(idOf(2)).notes[0].label).toBe('Changed on the LIVE computer');
    expect(useApp.getState().songs.map((s) => s.id)).toEqual([idOf(2), idOf(1)]);
    const applied = host.out('applied').flatMap((m) => (m as unknown as { parts: { key: string; hash: string }[] }).parts);
    expect(applied.map((a) => a.key)).toEqual(['setlist', songKey(idOf(2))]);
    expect(applied[1].hash).toBe(hashText(partText(song)));
    expect(mirrorStateForTest().appliedRev).toBe(8);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('a whole-show publish of the show this computer has (sent `full`, its parts ahead of its table) applies in place at its table', async () => {
    const A = liveShow('Show A');
    await standby();
    await fullSyncOf(A, 'show-A', 7);
    expect(opened).toEqual(['show-A']);
    // an edit on the LIVE computer while the session was down; on the re-up it publishes the whole show, `full`
    (A.get(songKey(idOf(1))) as SongPart).notes[0].label = 'Edited while apart';
    host.sent.length = 0;
    await onParts(serve(A, A.keys(), true, 8));
    await settle(10);
    expect(songDataFor(idOf(1)).notes[0].label).toBe('Note 1');      // whose they are, the table says
    onTable(tableOf('show-A', 8, A));
    await settle(10);
    expect(songDataFor(idOf(1)).notes[0].label).toBe('Edited while apart');
    expect(opened).toEqual(['show-A']);                              // in place: the show is not opened again
    expect(host.out('request')).toEqual([]);                         // nothing asked again: the parts were here
    expect(mirrorStateForTest()).toMatchObject({ showId: 'show-A', pendingFull: 0, appliedRev: 8 });
    const applied = host.out('applied').flatMap((m) => (m as unknown as { parts: { key: string; ok: boolean }[] }).parts);
    expect(applied).toEqual([expect.objectContaining({ key: songKey(idOf(1)), ok: true })]);
  });

  it('a part that arrives damaged is not applied and says so', async () => {
    const parts = liveShow();
    await standby();
    await fullSyncOf(parts);
    host.sent.length = 0;
    const msg = serve(parts, [songKey(idOf(1))], false, 9);
    urls.set(msg.parts[0].url, '{"tampered":true}');
    await onParts(msg);
    const applied = host.out('applied').flatMap((m) => (m as unknown as { parts: { ok: boolean; error?: string }[] }).parts);
    expect(applied).toEqual([expect.objectContaining({ ok: false, error: expect.stringMatching(/damaged/) })]);
    expect(songDataFor(idOf(1)).notes[0].label).toBe('Note 1');
  });

  it('a LightAct preset keeps this computer\'s own .la when the LIVE computer\'s is not here — at a full sync and in place (G7)', async () => {
    const preset = (projectPath: string) => ({ id: 'p1', projectPath, breadcrumb: 'a', rows: [], excludedTrackIds: [], holdToLayerEnd: false, errorTarget: 0.01, updatedAt: 'now', destination: {} }) as never;
    const parts = liveShow();
    (parts.get(songKey(idOf(1))) as SongPart).lightactPresets = [preset('C:/Main/show.la')];
    await standby();
    setBackupMachine(captureOverlay(useSettings.getState().set));
    // this computer's own show has the song, its preset pointed at its own copy of the LightAct project
    await fs().writeText('D:/Mine/show.la', 'la');
    useApp.getState().addSong({ name: 'Song 1', dur: 100, bpm: 120, nEv: 0, source: 'C:/x.wav', id: idOf(1) }, { activate: false });
    songDataFor(idOf(1)).lightactPresets = [preset('D:/Mine/show.la')];
    const la = () => songDataFor(idOf(1)).lightactPresets![0];
    await fullSyncOf(parts);
    expect(la().projectPath).toBe('D:/Mine/show.la');
    // pointed here at another copy of its own; the LIVE computer's next edit of the song keeps it
    await fs().writeText('D:/Mine2/show.la', 'la');
    la().projectPath = 'D:/Mine2/show.la';
    (parts.get(songKey(idOf(1))) as SongPart).notes[0].label = 'Edited';
    onTable(tableOf('show-A', 8, parts));
    await onParts(serve(parts, [songKey(idOf(1))], false, 8));
    await settle(4);
    expect(songDataFor(idOf(1)).notes[0].label).toBe('Edited');
    expect(la().projectPath).toBe('D:/Mine2/show.la');
  });

  it('a show this computer has open at the switch-on, or opens itself, keeps its presets\' .la as its own: a MAIN restarted with no show open comes back STANDBY and keeps it (G7) [0.43.0 review, 37]', async () => {
    const preset = (projectPath: string) => ({ id: 'p1', projectPath, breadcrumb: 'a', rows: [], excludedTrackIds: [], holdToLayerEnd: false, errorTarget: 0.01, updatedAt: 'now', destination: {} }) as never;
    const la = () => songDataFor(idOf(1)).lightactPresets![0].projectPath;
    // the other computer's show: song 1's preset points at a .la that is only on that computer
    const parts = liveShow();
    (parts.get(songKey(idOf(1))) as SongPart).lightactPresets = [preset('E:/BackupOnly/show.la')];
    // this computer's own show is open, its preset set before 0.43.0 (never saved through LIGHTACT BRIDGE since): BACKUP on
    await fs().writeText('C:/Shows/Tour/show.la', 'la');
    songDataFor(idOf(1)).lightactPresets = [preset('C:/Shows/Tour/show.la')];
    const ownShow = JSON.parse(JSON.stringify(serializeProject())) as ProjectFile;
    stops.push(startBackupMirror());
    await settle(4);
    expect(usePrefs.getState().backupMachine?.lightactPaths[`${idOf(1)}|p1`]).toBe('C:/Shows/Tour/show.la');
    // a restart with no show open: it comes back STANDBY, and the full sync of the other computer's show keeps its own .la
    for (const s of stops.splice(1)) s();
    resetBackupMirrorForTest(); resetBackupOverlayForTest();
    await standby();
    await fullSyncOf(parts);
    expect(la()).toBe('C:/Shows/Tour/show.la');
    // the same for a show it opens itself while BACKUP is on (File › Open, the start's reopen)
    for (const s of stops.splice(1)) s();
    resetBackupMirrorForTest(); resetBackupOverlayForTest();
    usePrefs.setState({ backupMachine: null });
    await newProject();
    stops.push(startBackupMirror());
    await loadProject(ownShow, undefined, { path: `${HOME}/Projects/Tour/Tour.struk` });
    await settle(4);
    expect(usePrefs.getState().backupMachine?.lightactPaths[`${idOf(1)}|p1`]).toBe('C:/Shows/Tour/show.la');
  });

  it('a slip on the STANDBY is put back from the text received within one poll, and the undo history goes', async () => {
    const parts = liveShow();
    await standby();
    await fullSyncOf(parts);
    setActiveSong(idOf(1));
    pushUndo();
    songDataFor(idOf(1)).notes[0].label = 'Slipped past the guard';
    E.lanes.push({ name: 'Slipped lane', color: '#fff' });
    expect(undoDepth()).toBeGreaterThan(0);
    const slipped = await checkSlips();
    await settle(4);
    expect(slipped).toEqual(expect.arrayContaining(['lanes', songKey(idOf(1))]));
    expect(songDataFor(idOf(1)).notes[0].label).toBe('Note 1');
    expect(E.lanes.some((l) => l.name === 'Slipped lane')).toBe(false);
    expect(undoDepth()).toBe(0);
    expect(logEntries().some((e) => e.src === 'backup' && e.msg.startsWith('BACKUP — an edit on this STANDBY computer was undone'))).toBe(true);
    // a change of this computer's own (its devices, a path) is not a slip
    useSettings.getState().update('outDev', 'dev-here');
    expect(await checkSlips()).toEqual([]);
  });
});
