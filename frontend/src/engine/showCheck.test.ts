import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { acknowledgeShowItem, applyPersistence, evaluateShowChecks, lastDeepRunAt, lastShowReport, resetShowCheckForTest, runShowCheck, setShowChecksForTest, startShowCheck, unacknowledgeShowItem, type PersistMem } from './showCheck';
import { SHOW_ACTIONS, useShowCheck, verdictOf, type ShowFix } from './showCheckStore';
import { DISABLED_WHILE_PLAYING } from './showCheckActions';
import { readShowContext } from './showCheckContext';
import { showCtx } from './showChecks/fixtures';
import type { AsyncNeed, CheckDef, RawFinding } from './showChecks/types';
import { useProject } from './projectStore';
import { logEntries, useLog } from '@/log/log';
import { useApp } from '@/store/app';
import { allSongData, setActiveSong, songDataFor } from './state';
import { addMapping, DEFAULT_MAPPINGS, removeMapping, setMappings, useRouting } from './routing';
import { defaultSettings, useSettings } from '@/settings/settings';
import { DEFAULT_ENGINES, useTimecode } from './timecode';
import { midiStarted, useMidi } from './midi';
import { useTransport } from './clock';
import { useStems } from './stems';
import { usePerform } from './perform';
import { useDeckSync } from './deckSync';
import { useAudioOutput } from './audioOutput';
import type { Analysis } from './analysis';
import { SHOW_CHECKS } from './showChecks';
import { BACKUP_CHECKS } from './showChecks/backup';
import { SETTINGS_TABS } from '@/settings/settings';
import { PANEL_KEYS } from '@/dock/tree';
import { isGenericHelp } from '@/shell/hoverHelpContent';
import { BUSY_HOST, busyShow } from '@/test/busyShow';
import { routeOverrides } from './routeOverride';
import { newGateDraft } from './routeGate';
import { setGateViewForTest } from './gateState';

/**
 * 0.39.0 SHOW CHECK — the runner: anti-flap, suppression, ACKNOWLEDGE, failure isolation, the slower reads under their
 * budget, what it may ask the host, that it only reads, that a fresh show reads OK, the cadence and the LOG rule.
 * Most tests run small checks of their own (setShowChecksForTest); what it asks the host, that it only reads, the
 * fresh show and the fix buttons run the real registry — over a fresh show and one with everything on (test/busyShow).
 */
const hang = vi.hoisted(() => ({ on: false }));
vi.mock('./showCheckContext', async (importOriginal) => {
  const m = await importOriginal<typeof import('./showCheckContext')>();
  return { ...m, readShowContext: (...a: Parameters<typeof m.readShowContext>) => (hang.on ? new Promise<never>(() => {}) : m.readShowContext(...a)) };
});

const ALL_NEEDS: AsyncNeed[] = ['mtcPorts', 'oscSenders', 'nets', 'outputsPeek', 'outputsRefresh', 'library', 'essSongs', 'files', 'arenaCompile', 'disk', 'load'];
let seq = 0;
function def(over: Partial<CheckDef> = {}): CheckDef {
  return { id: `t-${++seq}`, area: 'PLAYBACK', title: 'A test finding', severity: 'warning', reads: [], gate: () => true, run: () => null, ...over };
}
const finding = (over: Partial<RawFinding> = {}): RawFinding => ({ detail: 'Something on stage goes the wrong way — fix it before doors.', fix: null, ...over });
const showLines = () => logEntries().filter((e) => e.src === 'show check');

function fakeAnalysis(dur = 20): Analysis {
  const n = dur * 30;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0, 0.5], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}

/** A fresh show in the real stores: the project defaults, one analysed song that plays. */
function freshShow(opts: { songs?: number } = {}): void {
  useSettings.getState().replace(defaultSettings());
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
  useApp.setState({ songs: [], activeSong: 0, ready: true, midiLearn: null });
  allSongData().clear();
  setActiveSong(null);
  setMappings(DEFAULT_MAPPINGS());
  for (let k = 0; k < (opts.songs ?? 1); k++) {
    const i = useApp.getState().addSong({ name: `Song ${k + 1}`, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\song${k + 1}.wav` });
    const d = songDataFor(useApp.getState().songs[i].id);
    d.analysis = fakeAnalysis();
  }
  const first = useApp.getState().songs[0];
  if (first) { useApp.setState({ activeSong: 0 }); setActiveSong(first.id); }
  useProject.setState({ booted: true, started: true, loading: false, path: 'C:\\Shows\\Test.struk', name: 'Test', dirty: false, savedAt: Date.now() });
}

type Bridge = ((name: string, args: unknown[]) => unknown) & { mock: { calls: unknown[][] } };
const GiB = 1024 ** 3;
function nativeStub(answer: (name: string, args: unknown[]) => unknown = () => ({})): Bridge {
  const bridge = vi.fn((name: string, args: unknown[] = []) => {
    if (name === 'timecodeListMtcDevices') return { inputs: [], outputs: [] };
    if (name === 'oscListSenders' || name === 'netInterfaces') return [];
    // this computer [0.40.0]: every drive asked is C:\ with 400 GiB free, the processors 20 % busy, the special folders on C:
    if (name === 'fsVolumes') return { ok: true, volumes: ((args[0] as string[] | undefined) ?? []).map((path) => ({ path, present: true, root: 'C:\\', label: 'Windows', kind: 'fixed', freeBytes: 400 * GiB, totalBytes: 953 * GiB })) };
    if (name === 'machineLoad') return { ok: true, cpu: { now: 0.2, avg10: 0.2, avg60: 0.2, peak60: 0.3, seconds: 60 }, cores: 8 };
    if (name === 'fsSpecialPaths') return { ok: true, defaultHome: 'C:\\Users\\fx\\Documents\\StruKture', localAppData: 'C:\\Users\\fx\\AppData\\Local' };
    return answer(name, args);
  });
  const custom = vi.fn((name: string, args: unknown[]) => { const a = answer(name, args); return a === undefined ? bridge(name, args) : a; }) as unknown as Bridge;
  window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: custom } };
  return custom;
}
const calls = (b: Bridge) => b.mock.calls.map((c) => c[0] as string);

beforeAll(async () => {
  // load every module the reader imports (browser and desktop), so fake timers later only meet cached imports
  freshShow();
  await readShowContext({ deep: true, operator: false, hidden: false });
  nativeStub();
  await readShowContext({ deep: true, operator: false, hidden: false });
  await import('./showCheckActions');
  await import('./songs');
  await import('./oscViewerStore');
  await import('./libraryStore');
  await import('./essentia');
  await import('./keyframes');
  await import('./resolumeRuntime');
  await import('@/persist/fs');
  delete window.__JUCE__;
});

beforeEach(async () => {
  delete window.__JUCE__;
  hang.on = false;
  resetShowCheckForTest();
  setShowChecksForTest([]);
  freshShow();
  // the song library as a fresh session has it: a scan an earlier test's stub host failed is not this show's
  const { useLibrary } = await import('./libraryStore');
  useLibrary.setState({ entries: [], scannedAt: 0, complete: true, rootUnreadable: null, unreadable: [] });
});
afterEach(() => {
  resetShowCheckForTest();
  setShowChecksForTest(null);
  delete window.__JUCE__;
  vi.clearAllTimers();
  vi.useRealTimers();
});

describe('applyPersistence — time-based grace, hold, memory', () => {
  const d = { id: 'g', graceMs: 5000 };
  it('counts a finding exactly grace ms after it was first seen; BEING CONFIRMED until then, with its confirmAt', () => {
    let mem: PersistMem = new Map();
    let r = applyPersistence(mem, [{ def: d, finding: finding() }], 1000);
    expect(r.out[0]).toMatchObject({ state: 'checking', confirmAt: 6000, firstSeen: 1000 });
    mem = r.mem;
    r = applyPersistence(mem, [{ def: d, finding: finding() }], 5999);
    expect(r.out[0].state).toBe('checking');
    r = applyPersistence(r.mem, [{ def: d, finding: finding() }], 6000);
    expect(r.out[0].state).toBe('counted');
  });
  it('a change of severity or subjects keeps the first-seen time; a confirmed escalation counts at once', () => {
    let r = applyPersistence(new Map(), [{ def: d, finding: finding({ severity: 'warning' }) }], 0);
    r = applyPersistence(r.mem, [{ def: d, finding: finding({ severity: 'problem', subjects: [{ id: 's', label: 'S' }] }) }], 3000);
    expect(r.out[0]).toMatchObject({ firstSeen: 0, state: 'checking', confirmAt: 5000 });
    r = applyPersistence(r.mem, [{ def: d, finding: finding({ severity: 'warning' }) }], 5000);
    expect(r.out[0].state).toBe('counted');
    r = applyPersistence(r.mem, [{ def: d, finding: finding({ severity: 'problem' }) }], 5100);
    expect(r.out[0]).toMatchObject({ state: 'counted', firstSeen: 0 });
  });
  it('holdMs keeps a counted finding that cleared, then drops it; a pending one goes at once', () => {
    const h = { id: 'h', holdMs: 12000 };
    let r = applyPersistence(new Map(), [{ def: h, finding: finding({ detail: 'the players dropped off the network — the follow stops' }) }], 0);
    r = applyPersistence(r.mem, [{ def: h, finding: null }], 11999);
    expect(r.out).toHaveLength(1);
    expect(r.out[0]).toMatchObject({ state: 'counted', held: true });
    r = applyPersistence(r.mem, [{ def: h, finding: null }], 12000);
    expect(r.out).toHaveLength(0);
    expect(r.mem.has('h')).toBe(false);
    const p = applyPersistence(new Map(), [{ def: { id: 'p', graceMs: 5000, holdMs: 12000 }, finding: finding() }], 0);
    expect(applyPersistence(p.mem, [{ def: { id: 'p', graceMs: 5000, holdMs: 12000 }, finding: null }], 100).out).toHaveLength(0);
  });
  it('a check gated out loses its memory; one NOT CHECKED this run keeps it', () => {
    const r = applyPersistence(new Map(), [{ def: d, finding: finding() }], 0);
    expect(applyPersistence(r.mem, [], 1000).mem.has('g')).toBe(false);
    const kept = applyPersistence(r.mem, [{ def: d, finding: null, skipped: true }], 1000).mem;
    expect(kept.get('g')).toMatchObject({ firstSeen: 0 });
    expect(applyPersistence(kept, [{ def: d, finding: finding() }], 5000).out[0].state).toBe('counted');
  });
  it('NOT CHECKED is never a pass: a counted finding whose check could not run stays counted as last seen (stale) until a run sees it gone; one being confirmed is not carried', () => {
    const c = { id: 'c' };
    const r = applyPersistence(new Map(), [{ def: c, finding: finding({ severity: 'problem', subjects: [{ id: 'engine:1', label: 'ENG 1' }] }) }], 0);
    const s = applyPersistence(r.mem, [{ def: c, finding: null, skipped: true, carry: true }], 1000);
    expect(s.out).toHaveLength(1);
    expect(s.out[0]).toMatchObject({ state: 'counted', stale: true, firstSeen: 0, finding: { severity: 'problem', subjects: [{ id: 'engine:1' }] } });
    // again and again while it cannot run; the first run that can look and finds nothing drops it
    const s2 = applyPersistence(s.mem, [{ def: c, finding: null, skipped: true, carry: true }], 60000);
    expect(s2.out[0]).toMatchObject({ state: 'counted', stale: true });
    expect(applyPersistence(s2.mem, [{ def: c, finding: null }], 61000).out).toHaveLength(0);
    // its check stops applying: it goes
    expect(applyPersistence(s2.mem, [], 61000).out).toHaveLength(0);
    // the check ran and cannot tell now (what it was about changed since): not carried, its memory waits
    const told = applyPersistence(r.mem, [{ def: c, finding: null, skipped: true }], 1000);
    expect([told.out, told.mem.get('c')?.confirmed]).toEqual([[], true]);
    // being confirmed: nothing counted to carry, the memory waits
    const p = applyPersistence(new Map(), [{ def: d, finding: finding() }], 0);
    const pk = applyPersistence(p.mem, [{ def: d, finding: null, skipped: true, carry: true }], 1000);
    expect(pk.out).toHaveLength(0);
    expect(pk.mem.has('g')).toBe(true);
    // a held one is carried until its hold ends, then goes
    const h = { id: 'h2', holdMs: 12000 };
    let m = applyPersistence(new Map(), [{ def: h, finding: finding() }], 0).mem;
    m = applyPersistence(m, [{ def: h, finding: null }], 1000).mem;
    const carried = applyPersistence(m, [{ def: h, finding: null, skipped: true, carry: true }], 11000);
    expect(carried.out[0]).toMatchObject({ state: 'counted', stale: true, holdUntil: 12000 });
    const ended = applyPersistence(carried.mem, [{ def: h, finding: null, skipped: true, carry: true }], 12000);
    expect(ended.out).toHaveLength(0);
    expect(ended.mem.has('h2')).toBe(false);
  });
  it('a held finding says when its hold ends', () => {
    const h = { id: 'h3', holdMs: 12000 };
    const r = applyPersistence(new Map(), [{ def: h, finding: finding() }], 1500);
    expect(applyPersistence(r.mem, [{ def: h, finding: null }], 3000).out[0]).toMatchObject({ held: true, holdUntil: 13500 });
  });
  it('episodes: since counts from the oldest one still in it; one the last sight did not hold starts over, its grace again [0.41.0]', () => {
    const e = { id: 'e', graceMs: 5000 };
    // song A's bake went stale at 0 and stays so for hours
    let r = applyPersistence(new Map(), [{ def: e, finding: finding({ episodes: ['a@bake1'] }) }], 0);
    r = applyPersistence(r.mem, [{ def: e, finding: finding({ episodes: ['a@bake1'] }) }], 10_000_000);
    expect(r.out[0]).toMatchObject({ state: 'counted', firstSeen: 0 });
    // song B joins: A's start stands
    r = applyPersistence(r.mem, [{ def: e, finding: finding({ episodes: ['a@bake1', 'b@bake1'] }) }], 10_001_000);
    expect(r.out[0]).toMatchObject({ state: 'counted', firstSeen: 0 });
    // A baked again and clean: B's start
    r = applyPersistence(r.mem, [{ def: e, finding: finding({ episodes: ['b@bake1'] }) }], 10_002_000);
    expect(r.out[0]).toMatchObject({ state: 'counted', firstSeen: 10_001_000 });
    // B baked again and edited before the next run saw it clean: a new finding, from now
    r = applyPersistence(r.mem, [{ def: e, finding: finding({ episodes: ['b@bake2'] }) }], 10_003_000);
    expect(r.out[0]).toMatchObject({ state: 'checking', firstSeen: 10_003_000, confirmAt: 10_008_000 });
    // without episodes the first-seen time stays whatever the finding is about
    const plain = applyPersistence(new Map(), [{ def: e, finding: finding() }], 0);
    expect(applyPersistence(plain.mem, [{ def: e, finding: finding({ detail: 'something else entirely, said at length' }) }], 9000).out[0]).toMatchObject({ state: 'counted', firstSeen: 0 });
  });
});

describe('evaluateShowChecks — suppression, ACKNOWLEDGE, notes, failures', () => {
  it('suppression holds in either order', () => {
    const a = def({ id: 'a', suppressedBy: ['b'], run: () => finding() });
    const b = def({ id: 'b', run: () => finding() });
    for (const list of [[a, b], [b, a]]) {
      const ev = evaluateShowChecks(list, showCtx(), { mem: new Map(), acks: {} });
      expect(ev.items.map((i) => i.id)).toEqual(['b']);
    }
    const quiet = def({ id: 'b', run: () => null });
    expect(evaluateShowChecks([a, quiet], showCtx(), { mem: new Map(), acks: {} }).items.map((i) => i.id)).toEqual(['a']);
  });
  it('refine: a check stands down only for what another one found, in either order; nothing left is suppressed; one that throws keeps its finding [review 0.40.0 #21]', () => {
    const seen: string[][] = [];
    const both = finding({ subjects: [{ id: 'out:a', label: 'A' }, { id: 'out:b', label: 'B' }] });
    const r = def({
      id: 'r', run: () => both,
      refine: (_c, found) => { seen.push([...found].sort()); return found.has('b') ? finding({ subjects: [{ id: 'out:a', label: 'A' }] }) : both; },
    });
    const b = def({ id: 'b', run: () => finding() });
    for (const list of [[r, b], [b, r]]) {
      const ev = evaluateShowChecks(list, showCtx(), { mem: new Map(), acks: {} });
      expect(ev.items.map((i) => [i.id, i.subjects.map((s) => s.id)])).toEqual(expect.arrayContaining([['r', ['out:a']], ['b', []]]));
    }
    expect(seen).toEqual([['b', 'r'], ['b', 'r']]);
    // nothing left: suppressed — neither listed nor counted as passed
    const gone = def({ id: 'g', run: () => finding(), refine: () => null });
    const ev = evaluateShowChecks([gone], showCtx(), { mem: new Map(), acks: {} });
    expect([ev.items, ev.passed]).toEqual([[], 0]);
    // a refine that throws: the run's finding stands, and the failure is named
    const boom = def({ id: 'boom', run: () => finding(), refine: () => { throw new Error('refine boom'); } });
    const bad = evaluateShowChecks([boom], showCtx(), { mem: new Map(), acks: {} });
    expect(bad.items.map((i) => i.id)).toEqual(['boom']);
    expect(bad.failures).toEqual([{ id: 'boom', msg: 'refine boom' }]);
  });
  it('refine: what a live check carries while minimised is refined again — the subject another check reports now stands down from it; nothing left keeps it as it was [review 0.40.0 R16, S11]', () => {
    const both = finding({ subjects: [{ id: 'out:a', label: 'A' }, { id: 'out:b', label: 'B' }] });
    const covered = (f: RawFinding, found: ReadonlySet<string>) => {
      const left = (f.subjects ?? []).filter((s) => !found.has(s.id.slice(4)));
      return left.length ? { ...f, subjects: left } : null;
    };
    const r = def({ id: 'r', live: true, run: () => both, refine: (_c, found, carried) => covered(carried ?? both, found) });
    const finds = new Set<string>();
    const a = def({ id: 'a', run: () => (finds.has('a') ? finding() : null) });
    const b = def({ id: 'b', run: () => (finds.has('b') ? finding() : null) });
    const pass = (mem: PersistMem) => evaluateShowChecks([r, a, b], showCtx({ hidden: true }), { mem, acks: {} });
    const p1 = evaluateShowChecks([r, a, b], showCtx(), { mem: new Map(), acks: {} });
    finds.add('b');
    const p2 = pass(p1.mem);
    expect(p2.items.find((i) => i.id === 'r')).toMatchObject({ stale: expect.any(String), subjects: [{ id: 'out:a' }] });
    // b found nothing again: what it carries is whole again (its memory kept what it found)
    finds.delete('b');
    expect(pass(p2.mem).items.find((i) => i.id === 'r')?.subjects.map((s) => s.id)).toEqual(['out:a', 'out:b']);
    // both reported elsewhere: nothing left to narrow it to — it is kept as it was, with its memory: its check cannot look,
    // so what it counted may still be there, and the verdict never reads OK over it [S11]
    finds.add('a'); finds.add('b');
    const p3 = pass(p2.mem);
    expect(p3.items.map((i) => [i.id, i.state, i.subjects.map((s) => s.id)]).sort()).toEqual([['a', 'counted', []], ['b', 'counted', []], ['r', 'counted', ['out:a', 'out:b']]]);
    expect(p3.mem.has('r')).toBe(true);
    // the others clear while it still cannot run: it still counts, whole
    finds.clear();
    const p4 = pass(p3.mem);
    expect(p4.items.map((i) => [i.id, i.subjects.map((s) => s.id)])).toEqual([['r', ['out:a', 'out:b']]]);
    expect(verdictOf(p4.items)).not.toBe('OK');
  });
  it('ACKNOWLEDGE leaves a warning for tonight; another subject or an escalation counts again; a problem cannot be acknowledged', () => {
    const w = def({ id: 'w', run: () => finding({ subjects: [{ id: 'song:1', label: 'One' }] }) });
    const first = evaluateShowChecks([w], showCtx(), { mem: new Map(), acks: {} });
    const key = first.items[0].key;
    const acked = evaluateShowChecks([w], showCtx(), { mem: first.mem, acks: { [key]: true } });
    expect(acked.items[0].state).toBe('acknowledged');
    expect(verdictOf(acked.items)).toBe('OK');
    const other = def({ id: 'w', run: () => finding({ subjects: [{ id: 'song:2', label: 'Two' }] }) });
    expect(evaluateShowChecks([other], showCtx(), { mem: first.mem, acks: { [key]: true } }).items[0].state).toBe('counted');
    const worse = def({ id: 'w', run: () => finding({ severity: 'problem', subjects: [{ id: 'song:1', label: 'One' }] }) });
    const ev = evaluateShowChecks([worse], showCtx(), { mem: first.mem, acks: { [key]: true, [`w|problem|song:1`]: true } });
    expect(ev.items[0].state).toBe('counted');
    expect(verdictOf(ev.items)).toBe('NOT READY');
  });
  it('a note never moves the verdict', () => {
    const ev = evaluateShowChecks([def({ severity: 'info', run: () => finding() })], showCtx(), { mem: new Map(), acks: {} });
    expect(ev.items[0].state).toBe('note');
    expect(verdictOf(ev.items)).toBe('OK');
  });
  it('a gate or run that throws is NOT CHECKED and the others still run; a slice that could not be read makes its checks NOT CHECKED', () => {
    const list = [def({ id: 'g', gate: () => { throw new Error('gate boom'); } }), def({ id: 'r', run: () => { throw new Error('run boom'); } }), def({ id: 'ok', run: () => finding() }), def({ id: 'm', reads: ['midi'], run: () => finding() })];
    const ev = evaluateShowChecks(list, showCtx({ failed: { midi: 'boom' } }), { mem: new Map(), acks: {} });
    expect(ev.items.map((i) => i.id)).toEqual(['ok']);
    expect(ev.notChecked).toEqual([
      { id: 'g', area: 'PLAYBACK', title: 'A test finding', why: 'the check itself failed' },
      { id: 'r', area: 'PLAYBACK', title: 'A test finding', why: 'the check itself failed' },
      { id: 'm', area: 'PLAYBACK', title: 'A test finding', why: 'could not read MIDI' },
    ]);
    expect(ev.failures.map((f) => f.id)).toEqual(['g', 'r']);
  });
  it('minimised: a counted live finding still counts (stale, with the why of its NOT CHECKED line), and a check deferring to it still says nothing', () => {
    const live = def({ id: 'live', live: true, severity: 'problem', title: 'DECK SYNC sees no players', run: () => finding() });
    const quiet = def({ id: 'q', suppressedBy: ['live'], run: () => finding() });
    const first = evaluateShowChecks([live, quiet], showCtx(), { mem: new Map(), acks: {} });
    expect(first.items.map((i) => i.id)).toEqual(['live']);
    const hidden = evaluateShowChecks([live, quiet], showCtx({ hidden: true }), { mem: first.mem, acks: {} });
    expect(hidden.items.map((i) => [i.id, i.state, i.stale])).toEqual([['live', 'counted', 'the window is minimised — live readings pause while it is']]);
    expect(hidden.items[0].key).toBe(first.items[0].key);
    expect(verdictOf(hidden.items)).toBe('NOT READY');
    expect(hidden.notChecked.map((n) => n.id)).toEqual(['live']);
    expect(hidden.passed).toBe(0);
    // gated out while minimised: gone
    const off = def({ id: 'live', live: true, gate: () => false });
    const gone = evaluateShowChecks([off], showCtx({ hidden: true }), { mem: hidden.mem, acks: {} });
    expect([gone.items, gone.mem.has('live')]).toEqual([[], false]);
  });
  it('a counted finding whose read did not answer or whose slice could not be read still counts; the check\'s own Skip (what it was about changed since) does not', () => {
    let mode: 'find' | 'late' | 'changed' = 'find';
    const dmx = def({
      id: 'dmx', severity: 'problem', title: 'DMX is not going out', reads: ['routes'], needs: ['nets'],
      run: () => (mode === 'find' ? finding() : { skip: mode === 'late' ? 'the host did not answer in time — CHECK NOW again' : 'ART-NET DMX OUT has been changed since — it is tried on the next send' }),
    });
    const first = evaluateShowChecks([dmx], showCtx(), { mem: new Map(), acks: {} });
    mode = 'late';
    const late = evaluateShowChecks([dmx], showCtx({ needs: { timedOut: ['nets'] } }), { mem: first.mem, acks: {} });
    expect(late.items.map((i) => [i.id, i.state, i.stale])).toEqual([['dmx', 'counted', 'the host did not answer in time — CHECK NOW again']]);
    const broken = evaluateShowChecks([dmx], showCtx({ failed: { routes: 'boom' } }), { mem: first.mem, acks: {} });
    expect(broken.items.map((i) => [i.id, i.stale])).toEqual([['dmx', 'could not read the routes']]);
    mode = 'changed';
    const changed = evaluateShowChecks([dmx], showCtx(), { mem: first.mem, acks: {} });
    expect([changed.items, changed.notChecked.map((n) => n.id), verdictOf(changed.items)]).toEqual([[], ['dmx'], 'OK']);
  });
  it('a Skip is NOT CHECKED with its why; gated out is not applicable; nothing found is passed', () => {
    const ev = evaluateShowChecks([def({ run: () => ({ skip: 'the host did not answer in time' }) }), def({ gate: () => false }), def()], showCtx(), { mem: new Map(), acks: {} });
    expect(ev.notChecked[0].why).toBe('the host did not answer in time');
    expect(ev).toMatchObject({ notApplicable: 1, passed: 1, items: [] });
  });
});

describe('a run through the real stores', () => {
  it('a check that throws: NOT CHECKED, one warn line in the LOG, none on the second throw; the others still evaluate', async () => {
    setShowChecksForTest([def({ id: 'boom', run: () => { throw new Error('kaput'); } }), def({ id: 'fine', severity: 'problem', run: () => finding() })]);
    const before = showLines().length;
    const r = await runShowCheck({ reason: 'chip' });
    expect(r?.notChecked.map((n) => [n.id, n.why])).toEqual([['boom', 'the check itself failed']]);
    expect(r?.items.map((i) => i.id)).toEqual(['fine']);
    expect(showLines().filter((e) => e.msg === 'check boom failed · kaput' && e.level === 'warn')).toHaveLength(1);
    await runShowCheck({ reason: 'chip' });
    expect(showLines().filter((e) => e.msg.startsWith('check boom failed'))).toHaveLength(1);
    expect(showLines().length).toBeGreaterThan(before);
  });
  it('a slice that throws: its checks say "could not read …", one warn line', async () => {
    useMidi.setState({ map: null as unknown as Record<string, never> });
    try {
      setShowChecksForTest([def({ id: 'midi', reads: ['midi'], run: () => finding() }), def({ id: 'other', reads: ['transport'] })]);
      const r = await runShowCheck({ reason: 'chip' });
      expect(r?.notChecked).toEqual([{ id: 'midi', area: 'PLAYBACK', title: 'A test finding', why: 'could not read MIDI' }]);
      expect(r?.passed).toBe(1);
      expect(showLines().filter((e) => e.msg.startsWith('could not read MIDI'))).toHaveLength(1);
    } finally { useMidi.setState({ map: {} }); }
  });
  it('no project: report and chip null; a project: CHECKING, then the verdict', async () => {
    useProject.setState({ started: false });
    expect(await runShowCheck({ reason: 'chip' })).toBeNull();
    expect(useShowCheck.getState()).toMatchObject({ report: null, chip: null });
    useProject.setState({ started: true });
    setShowChecksForTest([def({ severity: 'problem', run: () => finding() })]);
    const pending = runShowCheck({ reason: 'chip' });
    expect(useShowCheck.getState().chip?.verdict).toBeNull();
    await pending;
    expect(useShowCheck.getState().chip).toMatchObject({ verdict: 'NOT READY', problems: 1, top: ['A test finding'] });
    // before the host handshake nothing runs
    useProject.setState({ booted: false });
    expect(await runShowCheck({ reason: 'chip' })).toBeNull();
  });
});

describe('the slower reads: budget, in-flight reuse, TTL', () => {
  it('a port list that never answers: the run ends within 2 s, its check is NOT CHECKED, the next run awaits the same call', async () => {
    vi.useFakeTimers();
    const bridge = nativeStub((n) => (n === 'timecodeListMtcDevices' ? new Promise(() => {}) : undefined));
    setShowChecksForTest([def({ id: 'mtc', reads: ['timecode'], needs: ['mtcPorts'], run: (c) => (c.needs.mtcPorts ? null : { skip: 'the MIDI port list did not answer in time' }) })]);
    let done = false;
    const p = runShowCheck({ reason: 'chip' }).then((r) => { done = true; return r; });
    await vi.advanceTimersByTimeAsync(1999);
    await vi.advanceTimersByTimeAsync(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toBe(true);
    expect((await p)?.notChecked.map((n) => n.why)).toEqual(['the MIDI port list did not answer in time']);
    const second = runShowCheck({ reason: 'chip' });
    await vi.advanceTimersByTimeAsync(2100);
    expect((await second)?.notChecked).toHaveLength(1);
    expect(calls(bridge).filter((n) => n === 'timecodeListMtcDevices')).toHaveLength(1);
  });
  it('a counted problem whose read does not answer this pass stays NOT READY: no OK in the chip, no OK line in the LOG', async () => {
    vi.useFakeTimers();
    let asked = 0;
    nativeStub((n) => (n === 'timecodeListMtcDevices' ? (++asked === 1 ? { inputs: [], outputs: [] } : new Promise(() => {})) : undefined));
    setShowChecksForTest([def({ id: 'mtc', severity: 'problem', title: 'MTC is not going out', reads: ['timecode'], needs: ['mtcPorts'], run: (c) => (c.needs.mtcPorts ? finding() : { skip: 'the MIDI port list did not answer in time' }) })]);
    const run = async () => { const p = runShowCheck({ reason: 'check-now', deep: true }); await vi.advanceTimersByTimeAsync(2100); return p; };
    expect((await run())?.verdict).toBe('NOT READY');
    const base = showLines().length;
    const r = await run();
    expect(asked).toBe(2);
    expect(r?.verdict).toBe('NOT READY');
    expect(r?.items.map((i) => [i.id, i.state, i.stale])).toEqual([['mtc', 'counted', 'the MIDI port list did not answer in time']]);
    expect(r?.notChecked.map((n) => n.id)).toEqual(['mtc']);
    expect(useShowCheck.getState().chip).toMatchObject({ verdict: 'NOT READY', problems: 1, notChecked: 1, top: ['MTC is not going out'] });
    expect(showLines().slice(base)).toEqual([]);
  });
  it('TTLs: the MTC ports 20 s, the networks 60 s; a deep run asks again', async () => {
    vi.useFakeTimers();
    const bridge = nativeStub();
    setShowChecksForTest([def({ reads: ['timecode'], needs: ['mtcPorts', 'nets'] })]);
    const run = async (deep = false) => { const p = runShowCheck({ reason: 'chip', deep }); await vi.advanceTimersByTimeAsync(10); await p; };
    const n = (name: string) => calls(bridge).filter((c) => c === name).length;
    await run();
    expect([n('timecodeListMtcDevices'), n('netInterfaces')]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(19000); await run();
    expect([n('timecodeListMtcDevices'), n('netInterfaces')]).toEqual([1, 1]);
    await vi.advanceTimersByTimeAsync(1500); await run();
    expect([n('timecodeListMtcDevices'), n('netInterfaces')]).toEqual([2, 1]);
    await vi.advanceTimersByTimeAsync(40000); await run();
    expect([n('timecodeListMtcDevices'), n('netInterfaces')]).toEqual([3, 2]);
    await run(true);
    expect([n('timecodeListMtcDevices'), n('netInterfaces')]).toEqual([4, 3]);
  });
});

describe('what SHOW CHECK may ask the host', () => {
  // the drives the show writes to and this computer's load are read on a timer run too [0.40.0]
  const TIMER = new Set(['timecodeListMtcDevices', 'oscListSenders', 'netInterfaces', 'fsVolumes', 'machineLoad', 'fsSpecialPaths']);
  const READ_FS = /^(fsStat|fsList|fsReadText|fsSpecialPaths|registerDataFile)$/;
  it('with every read wanted: a timer run asks only for the MTC ports, OSC senders, networks, drives and load; a CHECK NOW adds only file reads', async () => {
    const bridge = nativeStub(() => undefined);
    setShowChecksForTest([def({ reads: [], needs: ALL_NEEDS }), ...SHOW_CHECKS]);
    await runShowCheck({ reason: 'timer' });
    expect(calls(bridge).every((n) => TIMER.has(n))).toBe(true);
    expect(calls(bridge).length).toBeGreaterThan(0);
    bridge.mock.calls.length = 0;
    await runShowCheck({ reason: 'check-now', deep: true, operator: true });
    expect(calls(bridge).filter((n) => !TIMER.has(n) && !READ_FS.test(n))).toEqual([]);
  });
  it('a Mac, where the host lists the outputs: it reads the list too, and never sets the output [0.66.0]', async () => {
    const w = window as unknown as { AudioContext?: unknown };
    const had = w.AudioContext;
    w.AudioContext = class { /* WebKit: no setSinkId */ };
    try {
      const bridge = nativeStub((n) => (n === 'audioOutputStatus' ? { supported: true, devices: [], current: '', currentName: '', chosen: '' } : undefined));
      setShowChecksForTest([def({ reads: [], needs: ALL_NEEDS }), ...SHOW_CHECKS]);
      await runShowCheck({ reason: 'check-now', deep: true, operator: true });
      expect(calls(bridge)).toContain('audioOutputStatus');
      expect(calls(bridge).filter((n) => !TIMER.has(n) && !READ_FS.test(n) && n !== 'audioOutputStatus' && !/^(timecodeLtcOut(Status|Devices)|tcDeviceStatus)$/.test(n))).toEqual([]);
    } finally { w.AudioContext = had; }
  });
  it('a show with everything on: a timer run still asks only for the MTC ports, OSC senders, networks, drives and load; CHECK NOW adds only the song files, the library and the ESSENTIA analyses', async () => {
    freshShow({ songs: 2 });
    const undo = busyShow();
    try {
      const bridge = nativeStub(BUSY_HOST);
      setShowChecksForTest(null);
      const t = await runShowCheck({ reason: 'timer' });
      // nearly every check is in use (BACKUP's are not while BACKUP is off) [0.43.0]; DISGUISE BRIDGE's bake check needs
      // a Designer track read [0.50.0]; the SHOTZ BRIDGE's BACKUP reminder is not in use while BACKUP is off [0.51.0]; a show
      // without a FILLER slot has no filler-empty or filler-song-gates in use [0.58.0]
      expect(t!.notApplicable).toBeLessThanOrEqual(4 + BACKUP_CHECKS.length + 1 + 2);
      // the TOUCHDESIGNER BRIDGE's: songs with a scene it does not hold, its own clock while StruKture sends timecode
      expect(t!.items.map((i) => i.id)).toEqual(expect.arrayContaining(['td-song-not-baked', 'td-not-locked']));
      expect(new Set(calls(bridge))).toEqual(TIMER);
      bridge.mock.calls.length = 0;
      await runShowCheck({ reason: 'check-now', deep: true, operator: true });
      expect(calls(bridge).filter((n) => !TIMER.has(n) && !READ_FS.test(n))).toEqual([]);
      expect(calls(bridge)).toContain('fsStat');
    } finally { undo(); }
  });
});

describe('SHOW CHECK only reads', () => {
  /** a timer run and an MCP refresh over the real registry (and a check that wants every slower read) change nothing */
  const expectReadOnly = async () => {
    const getUserMedia = vi.fn(async () => { throw new Error('no'); });
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => [{ kind: 'audiooutput', deviceId: 'default', label: '' }], getUserMedia } });
    try {
      setShowChecksForTest([def({ reads: [], needs: ALL_NEEDS }), ...SHOW_CHECKS]);
      const app = () => { const a = useApp.getState(); return JSON.stringify({ songs: a.songs, activeSong: a.activeSong, ready: a.ready, drawer: a.drawer, songMenu: a.songMenu, tcEditSong: a.tcEditSong, midiLearn: a.midiLearn, settingsOpen: a.settingsOpen, dock: a.dock }); };
      const snap = () => JSON.stringify([useSettings.getState().set, useRouting.getState().mappings, useProject.getState(), useTimecode.getState(), useMidi.getState(), useTransport.getState(), useStems.getState(), usePerform.getState(), useDeckSync.getState(), useAudioOutput.getState()]) + app();
      const probe = addMapping(null); removeMapping(probe.id);
      const dirty = useProject.getState().dirty;
      const before = snap();
      const songs = allSongData().size;
      const started = midiStarted();
      await runShowCheck({ reason: 'timer' });
      await runShowCheck({ reason: 'mcp', deep: true, operator: false });
      expect(snap()).toBe(before);
      expect(allSongData().size).toBe(songs);
      expect(midiStarted()).toBe(started);
      expect(useProject.getState().dirty).toBe(dirty);
      expect(getUserMedia).not.toHaveBeenCalled();
      const next = addMapping(null); removeMapping(next.id);
      expect(Number(next.id.slice(3))).toBe(Number(probe.id.slice(3)) + 1);
    } finally { delete (navigator as { mediaDevices?: unknown }).mediaDevices; }
  };
  it('a timer run and an MCP refresh leave every store as it was, make no song data, start no MIDI, take no route id, ask no media permission', async () => {
    nativeStub(() => undefined);
    useProject.setState({ dirty: false });
    await expectReadOnly();
  });
  it('the same in a show with everything on', async () => {
    freshShow({ songs: 2 });
    const undo = busyShow();
    try {
      nativeStub(BUSY_HOST);
      await expectReadOnly();
    } finally { undo(); }
  });
});

describe('the fix buttons the checks give', () => {
  const TARGET_KEYS = new Set(['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow']);
  it('in a show with everything on: a known action, SHOUTED, specific help, a real view; the ones that wait for a stop say why', async () => {
    freshShow({ songs: 2 });
    const undo = busyShow();
    // the outputs named, a virtual cable among them (LTC can go there), the chosen music output gone
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => [{ kind: 'audiooutput', deviceId: 'default', label: 'Default - Speakers' }, { kind: 'audiooutput', deviceId: 'spk', label: 'Speakers' }, { kind: 'audiooutput', deviceId: 'cab', label: 'CABLE Input (VB-Audio Virtual Cable)' }] } });
    try {
      nativeStub(BUSY_HOST);
      setShowChecksForTest(null);
      const r = (await runShowCheck({ reason: 'check-now', deep: true, operator: true }))!;
      expect(r.items.length).toBeGreaterThanOrEqual(25);
      // subjects are `kind:key`, one of each per finding (ACKNOWLEDGE keys on them)
      for (const i of r.items) {
        const ids = i.subjects.map((s) => s.id);
        expect([i.id, ids.every((s) => /^[a-z]+:./.test(s)), new Set(ids).size === ids.length]).toEqual([i.id, true, true]);
      }
      const fixes: [string, ShowFix][] = [
        ...r.items.flatMap((i) => [i.fix, i.also, ...i.subjects.map((s) => s.fix)].filter((f): f is ShowFix => !!f).map((f) => [i.id, f] as [string, ShowFix])),
        ...r.notChecked.filter((n) => n.fix).map((n) => [n.id, n.fix!] as [string, ShowFix]),
      ];
      expect(fixes.length).toBeGreaterThanOrEqual(25);
      for (const [id, f] of fixes) {
        const where = `${id} › ${f.label}`;
        expect([where, f.label === f.label.toUpperCase(), f.help.length >= 30, isGenericHelp(f.help)]).toEqual([where, true, true, false]);
        expect([where, !!f.act || !!f.show]).toEqual([where, true]);
        if (f.act) expect([where, SHOW_ACTIONS.includes(f.act)]).toEqual([where, true]);
        if (f.act && DISABLED_WHILE_PLAYING.has(f.act)) expect([where, (f.disabledWhilePlaying ?? '').length > 0]).toEqual([where, true]);
        if (f.show) {
          expect([where, Object.keys(f.show).filter((k) => !TARGET_KEYS.has(k))]).toEqual([where, []]);
          if (f.show.settings) expect([where, SETTINGS_TABS.some(([tab]) => tab === f.show!.settings)]).toEqual([where, true]);
          if (f.show.panel) expect([where, (PANEL_KEYS as readonly string[]).includes(f.show.panel)]).toEqual([where, true]);
        }
      }
    } finally { undo(); delete (navigator as { mediaDevices?: unknown }).mediaDevices; }
  });
});

describe('BEAT GATES and LIVE OVERRIDE in a show with everything on [0.42.0]', () => {
  it('the OVERRIDE standing counts at once (X8), the gates on analysed songs pass, MIDI NOTE waits for MIDI; the undo takes the OVERRIDE away', async () => {
    freshShow({ songs: 2 });
    const undo = busyShow();
    try {
      nativeStub(BUSY_HOST);
      setShowChecksForTest(null);
      const r = (await runShowCheck({ reason: 'check-now', deep: true, operator: true }))!;
      const ovr = r.items.find((i) => i.id === 'rt-override-standing');
      expect(ovr).toMatchObject({ state: 'counted', severity: 'warning', title: 'A route is overridden — it sends a value set by hand' });
      expect(ovr!.subjects.map((s) => s.label)).toEqual([expect.stringMatching(/^ESS·RMS → \/busy\/\d+$/)]);
      // the busy show runs with BLACKOUT on
      expect(ovr!.detail).toContain('BLACKOUT sends 0 over it for now');
      expect(ovr!.fix).toMatchObject({ label: 'SHOW ROUTE', mcp: expect.stringMatching(/^set_route_override \{"id":"busy\d+","value":null\}$/) });
      expect(r.items.map((i) => i.id)).not.toContain('rt-gate-no-grid');
      expect(r.notChecked.find((n) => n.id === 'out-midi-notes')).toMatchObject({ why: 'MIDI ports are listed once MIDI starts', fix: { act: 'midi-start' } });
      expect(r.checked.find((c) => c.area === 'ROUTING')?.what).toMatch(/ routes on · 2 gated · 1 overridden · /);
    } finally { undo(); }
    expect(routeOverrides.size).toBe(0);
  });

  it('the reader carries the gate engine\'s own word, so a deck gate waiting for a beat grid is flagged (X13)', async () => {
    freshShow();
    const m = addMapping(null, { source: { v: 'deck:2:hit', name: 'DECK·HIT', color: '#ffffff' }, gate: newGateDraft({ curve: 'deck:2:hit', kind: 'OSC', addr: '/hit' }) });
    try {
      delete window.__JUCE__;
      setShowChecksForTest(null);
      // the engine has not seen it yet: no word, nothing flagged
      let c = await readShowContext({ deep: false, operator: false, hidden: false });
      expect(c.routes.all.find((r) => r.id === m.id)?.gate).toMatchObject({ clock: 'deck', canTrigger: true, why: null });
      expect((await runShowCheck({ reason: 'check-now', deep: true, operator: true }))!.items.map((i) => i.id)).not.toContain('rt-gate-no-grid');
      setGateViewForTest(m.id, { open: false, value: null, why: 'deck-no-grid' });
      c = await readShowContext({ deep: false, operator: false, hidden: false });
      expect(c.routes.all.find((r) => r.id === m.id)?.gate?.why).toBe('deck-no-grid');
      const f = (await runShowCheck({ reason: 'check-now', deep: true, operator: true }))!.items.find((i) => i.id === 'rt-gate-no-grid');
      expect(f).toMatchObject({ state: 'counted', title: 'Beat gates wait for a deck\'s beat grid' });
      expect(f!.detail).toContain('DECK 2 plays a track with no beat grid');
    } finally { setGateViewForTest(m.id, null); removeMapping(m.id); }
  });
});

describe('a fresh project reads OK', () => {
  /** the host answers every read: the song files are where the project says */
  const host = (name: string) => (name === 'fsStat' ? { ok: true, exists: true, isFile: true } : undefined);
  const variants: [string, () => void][] = [
    ['the desktop app', () => { nativeStub(host); }],
    ['the browser', () => { delete window.__JUCE__; }],
    ['a Mac', () => { nativeStub(host); Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }); }],
  ];
  for (const [name, setup] of variants) {
    it(`${name}: with and without a learned MIDI map, with the example routes pinned or not, and with no songs`, async () => {
      setup();
      // the outputs named, as the desktop app's web view lists them
      Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => [{ kind: 'audiooutput', deviceId: 'default', label: 'Default - Speakers' }, { kind: 'audiooutput', deviceId: 'spk', label: 'Speakers' }] } });
      try {
        setShowChecksForTest(null);
        const before = showLines().length;
        const check = async () => {
          const r = await runShowCheck({ reason: 'check-now', deep: true, operator: true });
          expect(r?.verdict).toBe('OK');
          expect(r?.items.filter((i) => i.state === 'counted')).toEqual([]);
          // and every check in use could run
          expect(r?.notChecked).toEqual([]);
          expect(r!.passed).toBeGreaterThan(0);
        };
        await check();
        useMidi.setState({ map: { tempo: { type: 'cc', ch: 0, cc: 74 } } });
        await check();
        useMidi.setState({ map: {} });
        setMappings(DEFAULT_MAPPINGS());
        expect(useRouting.getState().mappings.every((m) => m.songId === undefined)).toBe(true);
        await check();
        freshShow({ songs: 0 });
        await check();
        expect(showLines().length).toBe(before);
      } finally { delete (navigator as { platform?: unknown }).platform; delete (navigator as { mediaDevices?: unknown }).mediaDevices; }
    });
  }
});

describe('cadence', () => {
  const flush = async () => { for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(0); };
  const rev = () => useShowCheck.getState().reportRev;

  it('nothing before the handshake; booted + started → a run at 1.5 s; then every 30 s after the previous one', async () => {
    vi.useFakeTimers();
    useProject.setState({ booted: false });
    const stop = startShowCheck();
    await vi.advanceTimersByTimeAsync(5000);
    expect(lastShowReport()).toBeNull();
    useProject.setState({ booted: true });
    await vi.advanceTimersByTimeAsync(1499);
    expect(lastShowReport()).toBeNull();
    await vi.advanceTimersByTimeAsync(1); await flush();
    expect(lastShowReport()).not.toBeNull();
    const r1 = rev();
    await vi.advanceTimersByTimeAsync(29990); await flush();
    expect(rev()).toBe(r1);
    await vi.advanceTimersByTimeAsync(20); await flush();
    expect(rev()).toBe(r1 + 1);
    stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a finding being confirmed brings the next run to its confirmAt; never sooner than 1 s', async () => {
    vi.useFakeTimers();
    setShowChecksForTest([def({ graceMs: 5000, run: () => finding() })]);
    const stop = startShowCheck();
    await vi.advanceTimersByTimeAsync(1500); await flush();
    expect(lastShowReport()?.items[0].state).toBe('checking');
    await vi.advanceTimersByTimeAsync(5300); await flush();
    expect(lastShowReport()?.items[0].state).toBe('counted');
    stop();
  });

  it('requests during a run fold into one queued run; a run stuck for 15 s is replaced', async () => {
    vi.useFakeTimers();
    nativeStub((n) => (n === 'netInterfaces' ? new Promise((r) => setTimeout(() => r([]), 500)) : undefined));
    setShowChecksForTest([def({ reads: [], needs: ['nets'] })]);
    const warm = runShowCheck({ reason: 'chip' });
    await vi.advanceTimersByTimeAsync(600); await warm;
    const r0 = rev();
    const a = runShowCheck({ reason: 'check-now', deep: true });
    const b = runShowCheck({ reason: 'chip' });
    const c = runShowCheck({ reason: 'check-now', deep: true });
    expect(b).toBe(c);
    await vi.advanceTimersByTimeAsync(1500); await flush();
    await Promise.all([a, b]);
    expect(rev()).toBe(r0 + 2);
    expect((await c)?.deep).toBe(true);
    hang.on = true;
    void runShowCheck({ reason: 'chip' });
    await vi.advanceTimersByTimeAsync(15001);
    hang.on = false;
    const fresh = runShowCheck({ reason: 'chip' });
    await vi.advanceTimersByTimeAsync(1000); await flush();
    expect(await fresh).not.toBeNull();
    expect(showLines().filter((e) => e.msg === 'a check run did not finish in 15 s — starting again')).toHaveLength(1);
  });

  it('a show being opened: the report of the show it replaces goes at once; CHECKING… until the new one is judged', async () => {
    vi.useFakeTimers();
    setShowChecksForTest([def({ severity: 'problem', run: () => finding() })]);
    const stop = startShowCheck();
    await vi.advanceTimersByTimeAsync(1500); await flush();
    expect(lastShowReport()?.verdict).toBe('NOT READY');
    useProject.setState({ loading: true });
    expect(lastShowReport()).toBeNull();
    expect(useShowCheck.getState().chip?.verdict).toBeNull();
    expect(await runShowCheck({ reason: 'chip' })).toBeNull();
    useProject.setState({ loading: false, path: 'C:\\Shows\\Next.struk', name: 'Next' });
    await vi.advanceTimersByTimeAsync(1500); await flush();
    expect(lastShowReport()).toMatchObject({ verdict: 'NOT READY', show: 'Next', deep: true });
    stop();
  });

  it('start / stop / start leaves one timer; a second start is the same session', async () => {
    vi.useFakeTimers();
    const s1 = startShowCheck();
    expect(startShowCheck()).toBe(s1);
    s1();
    const s2 = startShowCheck();
    await vi.advanceTimersByTimeAsync(1500); await flush();
    await vi.advanceTimersByTimeAsync(2000);
    expect(vi.getTimerCount()).toBe(1);
    s2();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('minimised: timer runs skip; back: live checks settle again, a run at +3 s', async () => {
    vi.useFakeTimers();
    let vis: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
    try {
      setShowChecksForTest([def({ live: true, graceMs: 10000, run: () => finding() })]);
      const stop = startShowCheck();
      await vi.advanceTimersByTimeAsync(1500); await flush();
      const firstSince = lastShowReport()!.items[0].since;
      vis = 'hidden';
      const r1 = rev();
      await vi.advanceTimersByTimeAsync(60000); await flush();
      expect(rev()).toBe(r1);
      vis = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(3000); await flush();
      expect(rev()).toBeGreaterThan(r1);
      const item = lastShowReport()!.items[0];
      expect(item.state).toBe('checking');
      expect(item.since).toBeGreaterThan(firstSince);
      stop();
    } finally { delete (document as { visibilityState?: unknown }).visibilityState; }
  });

  it('a counted live finding: an MCP read while minimised keeps it counted; back, it stays counted with its since — no OK in between, no LOG line', async () => {
    vi.useFakeTimers();
    let vis: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => vis });
    try {
      setShowChecksForTest([def({ live: true, severity: 'problem', title: 'DECK SYNC sees no players', graceMs: 10000, run: () => finding() })]);
      const stop = startShowCheck();
      await vi.advanceTimersByTimeAsync(1500); await flush();
      // confirmed where its grace ends: the chain runs there
      await vi.advanceTimersByTimeAsync(10500); await flush();
      expect(lastShowReport()?.verdict).toBe('NOT READY');
      const since = lastShowReport()!.items[0].since;
      const base = showLines().length;
      vis = 'hidden';
      const p = runShowCheck({ reason: 'mcp' });
      await flush();
      const r = await p;
      expect(r?.verdict).toBe('NOT READY');
      expect(r?.items[0]).toMatchObject({ state: 'counted', stale: 'the window is minimised — live readings pause while it is', since });
      expect(useShowCheck.getState().chip?.verdict).toBe('NOT READY');
      await vi.advanceTimersByTimeAsync(60000); await flush();
      vis = 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(3000); await flush();
      const back = lastShowReport()!;
      expect(back.hidden).toBe(false);
      expect(back.verdict).toBe('NOT READY');
      expect(back.items[0]).toMatchObject({ state: 'counted', since });
      expect(back.items[0].stale).toBeUndefined();
      expect(showLines().slice(base)).toEqual([]);
      stop();
    } finally { delete (document as { visibilityState?: unknown }).visibilityState; }
  });

  it('a held finding drops when its hold ends: the next run is scheduled there, not 30 s on', async () => {
    vi.useFakeTimers();
    let bad: RawFinding | null = finding({ severity: 'problem' });
    setShowChecksForTest([def({ id: 'held', severity: 'problem', title: 'DECK SYNC sees no players', holdMs: 12000, run: () => bad })]);
    const stop = startShowCheck();
    await vi.advanceTimersByTimeAsync(1500); await flush();
    expect(lastShowReport()?.verdict).toBe('NOT READY');
    // the players are back at 3 s: held until 12 s after it was last seen (1.5 s)
    bad = null;
    await vi.advanceTimersByTimeAsync(1500);
    const p = runShowCheck({ reason: 'check-now', deep: true }); await flush(); await p;
    expect(lastShowReport()?.items[0]).toMatchObject({ id: 'held', state: 'counted' });
    await vi.advanceTimersByTimeAsync(10400); await flush();
    expect(lastShowReport()?.verdict).toBe('NOT READY');
    await vi.advanceTimersByTimeAsync(400); await flush();
    expect(lastShowReport()).toMatchObject({ verdict: 'OK', items: [] });
    stop();
  });

  it('a run in flight when a show starts opening publishes nothing of the show before: CHECKING… until the new one is judged', async () => {
    vi.useFakeTimers();
    nativeStub((n) => (n === 'netInterfaces' ? new Promise((r) => setTimeout(() => r([]), 500)) : undefined));
    setShowChecksForTest([def({ severity: 'problem', reads: [], needs: ['nets'], run: () => finding() })]);
    const stop = startShowCheck();
    await vi.advanceTimersByTimeAsync(1500); await vi.advanceTimersByTimeAsync(600); await flush();
    expect(lastShowReport()).toMatchObject({ verdict: 'NOT READY', show: 'Test' });
    const base = showLines().length;
    const inFlight = runShowCheck({ reason: 'check-now', deep: true, operator: true });
    await vi.advanceTimersByTimeAsync(100);
    useProject.setState({ loading: true });
    expect(useShowCheck.getState().chip?.verdict).toBeNull();
    await vi.advanceTimersByTimeAsync(600); await flush();
    expect(await inFlight).toBeNull();
    expect(lastShowReport()).toBeNull();
    expect(useShowCheck.getState().chip?.verdict).toBeNull();
    useProject.setState({ loading: false, path: 'C:\\Shows\\Next.struk', name: 'Next' });
    await vi.advanceTimersByTimeAsync(1500); await vi.advanceTimersByTimeAsync(600); await flush();
    expect(lastShowReport()).toMatchObject({ verdict: 'NOT READY', show: 'Next' });
    // the new show's first line only (5 s after the last one) — none for the show before
    await vi.advanceTimersByTimeAsync(5000);
    expect(showLines().slice(base).map((e) => e.msg)).toEqual(['NOT READY — new: A test finding · 1 problem']);
    stop();
  });

  it('Save As is the same show: acknowledgements, findings settling and the file pass stay, no CHECKING…; another show opened forgets them', async () => {
    vi.useFakeTimers();
    setShowChecksForTest([def({ id: 'w', title: 'TEMPO is at ×1.05', run: () => finding() }), def({ id: 'g', severity: 'problem', title: 'MTC is not going out', graceMs: 5000, run: () => finding() })]);
    const run = async (req: Parameters<typeof runShowCheck>[0] = { reason: 'chip' }) => { const p = runShowCheck(req); await vi.advanceTimersByTimeAsync(0); return p; };
    const r1 = (await run({ reason: 'check-now', deep: true, operator: true }))!;
    const w = r1.items.find((i) => i.id === 'w')!;
    const confirmAt = r1.items.find((i) => i.id === 'g')!.confirmAt;
    expect(acknowledgeShowItem(w.key)).toBe(true);
    const deepAt = lastDeepRunAt();
    expect(deepAt).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(1000);
    const base = showLines().length;
    useProject.setState({ path: 'C:\\Shows\\Test copy.struk', name: 'Test copy' });
    const p = runShowCheck({ reason: 'project' });
    expect(useShowCheck.getState().chip?.verdict).toBe('OK');
    await vi.advanceTimersByTimeAsync(0);
    const r2 = (await p)!;
    expect(useShowCheck.getState().acks).toEqual({ [w.key]: true });
    expect(r2.items.find((i) => i.id === 'w')!.state).toBe('acknowledged');
    expect(r2.items.find((i) => i.id === 'g')).toMatchObject({ state: 'checking', confirmAt });
    expect(lastDeepRunAt()).toBe(deepAt);
    expect(r2.show).toBe('Test copy');
    expect(showLines().slice(base)).toEqual([]);
    // another show opened (a load): forgotten
    useProject.setState({ loading: true });
    await run();
    useProject.setState({ loading: false, path: 'C:\\Shows\\Other.struk', name: 'Other' });
    const r3 = (await run())!;
    expect(useShowCheck.getState().acks).toEqual({});
    expect(r3.items.find((i) => i.id === 'w')!.state).toBe('counted');
    expect(r3.items.find((i) => i.id === 'g')!.confirmAt).toBeGreaterThan(confirmAt!);
    expect(lastDeepRunAt()).toBe(0);
  });
});

describe('the LOG', () => {
  it('nothing for an OK first result; a line per change of what counts (warn when added, info when cleared), never an error; 5 s apart', async () => {
    vi.useFakeTimers();
    let bad: RawFinding | null = null;
    setShowChecksForTest([def({ id: 'x', title: 'LOOP is on', run: () => bad })]);
    const errs = useLog.getState().errCount;
    const base = showLines().length;
    const lines = () => showLines().slice(base);
    const run = async () => { const p = runShowCheck({ reason: 'chip' }); await vi.advanceTimersByTimeAsync(0); await p; };
    await run();
    expect(lines()).toHaveLength(0);
    bad = finding({ severity: 'problem' });
    await run();
    expect(lines().at(-1)).toMatchObject({ level: 'warn', msg: 'NOT READY — new: LOOP is on · 1 problem' });
    expect(lines().at(-1)!.detail).toBe('PROBLEM · PLAYBACK · LOOP is on — Something on stage goes the wrong way — fix it before doors.');
    // only the detail changes: nothing
    bad = finding({ severity: 'problem', detail: 'other words, the same finding on stage' });
    await run();
    expect(lines()).toHaveLength(1);
    // inside 5 s: folded into one line when the gap is over
    bad = null;
    await run();
    expect(lines()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines()).toHaveLength(2);
    expect(lines().at(-1)).toMatchObject({ level: 'info', msg: 'OK — nothing that is in use needs you' });
    // a warning that comes and goes inside the window: one line for what it ends at
    await vi.advanceTimersByTimeAsync(5000);
    bad = finding();
    await run();
    expect(lines().at(-1)).toMatchObject({ level: 'warn', msg: 'NEEDS ATTENTION — new: LOOP is on · 1 warning' });
    bad = null; await run();
    bad = finding({ severity: 'problem' }); await run();
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines()).toHaveLength(4);
    expect(lines().at(-1)).toMatchObject({ level: 'warn', msg: 'NOT READY — new: LOOP is on · 1 problem' });
    expect(useLog.getState().errCount).toBe(errs);
  });

  it('ACKNOWLEDGE and UNDO: one line each, warnings only', async () => {
    setShowChecksForTest([def({ id: 'w', title: 'TEMPO is at ×1.05', run: () => finding() }), def({ id: 'p', severity: 'problem', title: 'MTC is not going out', run: () => finding() })]);
    const r = await runShowCheck({ reason: 'chip' });
    const w = r!.items.find((i) => i.id === 'w')!, p = r!.items.find((i) => i.id === 'p')!;
    const n = showLines().length;
    expect(acknowledgeShowItem(p.key)).toBe(false);
    expect(acknowledgeShowItem(w.key)).toBe(true);
    expect(showLines().slice(n).map((e) => e.msg)).toEqual(['acknowledged for tonight: TEMPO is at ×1.05']);
    expect(lastShowReport()!.items.find((i) => i.id === 'w')!.state).toBe('acknowledged');
    expect(useShowCheck.getState().chip).toMatchObject({ verdict: 'NOT READY', warnings: 0, acknowledged: 1 });
    // a run after keeps it acknowledged; UNDO counts it again
    await runShowCheck({ reason: 'chip' });
    expect(lastShowReport()!.items.find((i) => i.id === 'w')!.state).toBe('acknowledged');
    expect(unacknowledgeShowItem(w.key)).toBe(true);
    expect(showLines().slice(n).map((e) => e.msg)).toEqual(['acknowledged for tonight: TEMPO is at ×1.05', 'counted again: TEMPO is at ×1.05']);
    expect(useShowCheck.getState().chip).toMatchObject({ warnings: 1, acknowledged: 0 });
    // another show opened forgets it
    acknowledgeShowItem(w.key);
    useProject.setState({ loading: true });
    expect(await runShowCheck({ reason: 'chip' })).toBeNull();
    useProject.setState({ loading: false, path: 'C:\\Shows\\Other.struk' });
    await runShowCheck({ reason: 'chip' });
    expect(useShowCheck.getState().acks).toEqual({});
  });

  it('ACKNOWLEDGE while a change is folding into the next line: that line is the report as it is now, never the warning just acknowledged as new', async () => {
    vi.useFakeTimers();
    let loop: RawFinding | null = null;
    setShowChecksForTest([def({ id: 'w', title: 'TEMPO is at ×1.05', run: () => finding() }), def({ id: 'x', title: 'LOOP is on', run: () => loop })]);
    const base = showLines().length;
    const lines = () => showLines().slice(base).map((e) => e.msg);
    const run = async () => { const p = runShowCheck({ reason: 'chip' }); await vi.advanceTimersByTimeAsync(0); return p; };
    const r = await run();
    expect(lines()).toEqual(['NEEDS ATTENTION — new: TEMPO is at ×1.05 · 1 warning']);
    // inside 5 s: LOOP folds into the next line; then TEMPO is acknowledged
    loop = finding();
    await run();
    expect(acknowledgeShowItem(r!.items[0].key)).toBe(true);
    await vi.advanceTimersByTimeAsync(5000);
    expect(lines()).toEqual(['NEEDS ATTENTION — new: TEMPO is at ×1.05 · 1 warning', 'acknowledged for tonight: TEMPO is at ×1.05', 'NEEDS ATTENTION — new: LOOP is on · 1 warning']);
    // and the run after says nothing of TEMPO clearing
    await vi.advanceTimersByTimeAsync(5000);
    await run();
    expect(lines()).toHaveLength(3);
  });

  it('a first result still folding into the next line that ends OK writes nothing', async () => {
    vi.useFakeTimers();
    let bad: RawFinding | null = finding({ severity: 'problem' });
    setShowChecksForTest([def({ id: 'x', title: 'LOOP is on', run: () => bad })]);
    const run = async () => { const p = runShowCheck({ reason: 'chip' }); await vi.advanceTimersByTimeAsync(0); return p; };
    // a line now, then another show opens: its first result (NOT READY) is inside 5 s of that line, so it folds
    await run();
    useProject.setState({ loading: true });
    await run();
    useProject.setState({ loading: false, path: 'C:\\Shows\\Next.struk', name: 'Next' });
    const base = showLines().length;
    expect((await run())?.verdict).toBe('NOT READY');
    bad = null;
    expect((await run())?.verdict).toBe('OK');
    await vi.advanceTimersByTimeAsync(6000);
    expect(showLines().slice(base)).toEqual([]);
  });
});

describe('cost', () => {
  it('300 songs, 3 000 routes, 64 destinations, 8 engines: the median run under 25 ms; an identical run moves no chip', async () => {
    freshShow({ songs: 0 });
    const songs = Array.from({ length: 300 }, (_v, k) => ({ id: `song_p${k}`, name: `Song ${k}`, dur: 200, bpm: 120, nEv: 0, tcOffset: `01:${String(k % 60).padStart(2, '0')}:00:00`, source: `C:\\Music\\${k}.wav`, jobs: { stems: '—' as const, analyze: '—' as const, midi: '—' as const, cues: '—' as const } }));
    useApp.setState({ songs, activeSong: 0 });
    useSettings.getState().replace({ ...defaultSettings(), dests: Array.from({ length: 64 }, (_v, k) => ({ on: true, name: `Dest ${k}`, host: `10.0.${k}.1`, port: String(9000 + k) })) });
    setMappings(Array.from({ length: 3000 }, (_v, k) => ({ id: `r${k}`, src: 'AN·ENERGY', curve: 'energy', color: '#ffffff', target: `Dest ${k % 64}`, addr: `/x/${k}`, kind: 'OSC' as const, on: true, songId: k % 2 ? null : `song_p${k % 300}` })));
    setShowChecksForTest(null);
    await runShowCheck({ reason: 'chip' });
    const times: number[] = [];
    for (let k = 0; k < 5; k++) times.push((await runShowCheck({ reason: 'chip' }))!.durationMs);
    times.sort((a, b) => a - b);
    expect(times[2]).toBeLessThan(25);
    const chipRev = useShowCheck.getState().rev;
    await runShowCheck({ reason: 'chip' });
    expect(useShowCheck.getState().rev).toBe(chipRev);
  });
});
