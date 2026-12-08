import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { handleMcpRequest, resetFollowReads } from './mcp';
import { acknowledgeShowItem, lastShowReport, resetShowCheckForTest, runShowCheck, setShowChecksForTest } from './showCheck';
import { AREA_ORDER, useShowCheck, type ShowFix } from './showCheckStore';
import { SHOW_CHECK_GUIDE } from './showCheckGuide';
import type { CheckDef, RawFinding } from './showChecks/types';
import { useProject } from './projectStore';
import { allSongData, setActiveSong, songDataFor } from './state';
import { DEFAULT_MAPPINGS, mappings, setMappings } from './routing';
import { DEFAULT_ENGINES, useTimecode } from './timecode';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { clearLog, logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';
import { BUSY_HOST, busyShow } from '@/test/busyShow';
import type { Analysis } from './analysis';

/**
 * 0.39.0 get_show_check: the SHOW CHECK verdict and every finding with its fix, as a model reads it — targets the `show`
 * tool takes as they are, a read that never runs a fix, refresh checking again now, and FOLLOW opening the panel once.
 */
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const mcpLines = () => logEntries().filter((e) => e.src === 'mcp');
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

let seq = 0;
function def(over: Partial<CheckDef> = {}): CheckDef {
  return { id: `t-${++seq}`, area: 'PLAYBACK', title: 'A test finding', severity: 'warning', reads: [], gate: () => true, run: () => null, ...over };
}
const DETAIL = 'Something on stage goes the wrong way — fix it before doors.';
const finding = (over: Partial<RawFinding> = {}): RawFinding => ({ detail: DETAIL, fix: null, ...over });
const help = 'Opens the place the fix is made — nothing in the show changes.';

function fakeAnalysis(dur = 20): Analysis {
  const n = dur * 30;
  const flat = new Float32Array(n).fill(0.5);
  const C = { full: flat, low: flat, bass: flat, mid: flat, high: flat, pitch: flat, energy: flat, brightness: flat, vocal: flat, density: flat };
  return { dur, sr: 44100, C, pitchData: new Float32Array(0), wpk: new Float32Array(0), flux: new Float32Array(n), bpm: 120, beatDur: 0.5, beats: [0, 0.5], downbeats: [0], events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [], bassNotes: [], totalBeats: 40 } as unknown as Analysis;
}

/** A show in the real stores: the project defaults and the example routes, three songs, the first one playing. */
function freshShow(): void {
  useSettings.getState().replace(defaultSettings());
  useTimecode.setState({ engines: DEFAULT_ENGINES() });
  useApp.setState({ songs: [], activeSong: 0, ready: true, midiLearn: null, drawer: false, songMenu: -1, tcEditSong: -1 });
  useApp.getState().choosePreset('STUDIO');
  allSongData().clear();
  setActiveSong(null);
  setMappings(DEFAULT_MAPPINGS());
  for (const name of ['Song 1', 'Song 2', 'Song 3']) {
    const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav` }, { activate: false });
    songDataFor(useApp.getState().songs[i].id).analysis = fakeAnalysis();
  }
  useApp.setState({ activeSong: 0 });
  setActiveSong(useApp.getState().songs[0].id);
  useProject.setState({ booted: true, started: true, loading: false, path: 'C:\\Shows\\Test.struk', name: 'Test', dirty: false, savedAt: Date.now() });
  usePrefs.setState({ mcpDev: false, mcpFollow: false });
}

/** One of each: a problem, a warning, a note, one being confirmed, one NOT CHECKED, one gated out, one passed. */
function showChecks(): CheckDef[] {
  const songId = useApp.getState().songs[1].id;
  const routeId = mappings()[0].id;
  const tc: ShowFix = { label: 'SET TC OFFSET', help: "Open SET LIST with Song 2's TC offset field, ready to type the show-clock time it starts at.", show: { setList: songId, setListTc: true } };
  return [
    def({ id: 'p', area: 'TIMECODE', severity: 'problem', title: 'A song has no TC offset', run: () => finding({
      subjects: [{ id: `song:${songId}`, label: 'Song 2', songId, fix: tc }], fix: tc,
      also: { label: 'OPEN SETTINGS › TIMECODE', help, show: { settings: 'tc' }, mcp: 'timecode_out {"generator":true}' },
    }) }),
    def({ id: 'w', area: 'PLAYBACK', title: 'LOOP is on', run: () => finding({
      subjects: [{ id: `route:${routeId}`, label: 'AN·ENERGY', routeId }],
      fix: { label: 'LOOP OFF', help: 'Turn the transport\'s LOOP off — the song then plays through. The I and O points stay.', act: 'loop-off' },
      also: { label: 'SHOW ROUTE', help, show: { route: routeId } },
    }) }),
    def({ id: 'n', area: 'MCP', severity: 'info', title: 'Developer tools are open to models', run: () => finding({ fix: { label: 'GUIDE', help, show: { guide: SHOW_CHECK_GUIDE } } }) }),
    def({ id: 'c', area: 'DECKS & LIVE', title: 'No players on the DJ network', graceMs: 12000, run: () => finding() }),
    def({ id: 's', area: 'OUTPUTS', title: 'A destination cannot be reached', run: () => ({ skip: 'the host did not answer in time — CHECK NOW again' }) }),
    def({ id: 'off', area: 'INTEGRATIONS', gate: () => false }),
    def({ id: 'ok', area: 'SONGS' }),
  ];
}

beforeAll(async () => {
  // load every module the context reader imports, so the first test does not pay for it
  freshShow();
  setShowChecksForTest([]);
  await runShowCheck({ reason: 'chip' });
}, 30000);

beforeEach(() => {
  resetShowCheckForTest();
  setShowChecksForTest([]);
  freshShow();
});
afterEach(() => {
  resetShowCheckForTest();
  setShowChecksForTest(null);
  useApp.getState().openSettings(false);
});

describe('get_show_check', () => {
  it('the verdict, the counts and every finding with its fix — counted, acknowledged and notes in panel order; what is being confirmed apart', async () => {
    setShowChecksForTest(showChecks());
    const songId = useApp.getState().songs[1].id, routeId = mappings()[0].id;
    const r = await call('get_show_check');
    expect(r.isError).toBe(false);
    const v = r.value;
    const report = lastShowReport()!;
    expect(Object.keys(v).sort()).toEqual(['ageSec', 'app', 'checked', 'checkedAt', 'checking', 'counts', 'deep', 'factoryRoutesNotJudged', 'hidden', 'hint', 'items', 'machine', 'notChecked', 'platform', 'show', 'verdict']);
    expect(v).toMatchObject({ verdict: 'NOT READY', checkedAt: new Date(report.checkedAt).toISOString(), ageSec: 0, deep: false, hidden: report.hidden, app: report.app, platform: report.platform, show: 'Test', factoryRoutesNotJudged: 4 });
    expect(v.counts).toEqual({ problem: 1, warning: 1, info: 1, checking: 1, acknowledged: 0, notChecked: 1, passed: 1, notApplicable: 1 });
    expect(v.items).toEqual([
      {
        id: 'p', key: `p|problem|song:${songId}`, area: 'TIMECODE', severity: 'problem', title: 'A song has no TC offset', detail: DETAIL,
        subjects: [{ label: 'Song 2', songId }],
        fix: { label: 'SET TC OFFSET', show: { setList: songId, setListTc: true } },
        also: { label: 'OPEN SETTINGS › TIMECODE', show: { settings: 'tc' }, mcp: 'timecode_out {"generator":true}' },
        acknowledged: false, sinceSec: 0,
      },
      {
        id: 'w', key: `w|warning|route:${routeId}`, area: 'PLAYBACK', severity: 'warning', title: 'LOOP is on', detail: DETAIL,
        subjects: [{ label: 'AN·ENERGY', routeId }], fix: { label: 'LOOP OFF', action: 'loop-off' }, also: { label: 'SHOW ROUTE', show: { route: routeId } },
        acknowledged: false, sinceSec: 0,
      },
      { id: 'n', key: 'n|info|', area: 'MCP', severity: 'info', title: 'Developer tools are open to models', detail: DETAIL, subjects: [], fix: { label: 'GUIDE', show: { guide: SHOW_CHECK_GUIDE } }, acknowledged: false, sinceSec: 0 },
    ]);
    expect(v.checking).toEqual([{ id: 'c', title: 'No players on the DJ network', confirmInSec: 12 }]);
    expect(v.notChecked).toEqual([{ id: 's', area: 'OUTPUTS', title: 'A destination cannot be reached', why: 'the host did not answer in time — CHECK NOW again' }]);
    expect(v.checked.map((c: { area: string }) => c.area)).toEqual([...AREA_ORDER]);
    expect(v.checked.find((c: { area: string }) => c.area === 'PROJECT').what).toMatch(/^Test · autosave /);
    expect(v.hint).toBe("pass an item's fix.show to the show tool to bring the fix into view; actions are buttons the operator presses in SHOW CHECK; refresh:true checks again now");
  });

  it('a counted problem whose check could not run this time stays counted, saying so (notCheckedNow) — never a pass', async () => {
    let broken = false;
    setShowChecksForTest([def({ id: 'x', area: 'OUTPUTS', severity: 'problem', title: 'DMX is not going out', run: () => { if (broken) throw new Error('boom'); return finding(); } })]);
    await runShowCheck({ reason: 'chip' });
    expect(lastShowReport()!.verdict).toBe('NOT READY');
    broken = true;
    await runShowCheck({ reason: 'chip' });
    const v = (await call('get_show_check')).value;
    expect(v.verdict).toBe('NOT READY');
    expect(v.counts).toMatchObject({ problem: 1, notChecked: 1 });
    expect(v.items).toHaveLength(1);
    expect(v.items[0]).toMatchObject({ id: 'x', severity: 'problem', detail: DETAIL, notCheckedNow: 'the check itself failed' });
    expect(v.notChecked).toEqual([{ id: 'x', area: 'OUTPUTS', title: 'DMX is not going out', why: 'the check itself failed' }]);
    // seen again: no notCheckedNow
    broken = false;
    await runShowCheck({ reason: 'chip' });
    expect((await call('get_show_check')).value.items[0].notCheckedNow).toBeUndefined();
  });

  it('an acknowledged warning is listed as acknowledged and counts no more; a problem stays counted', async () => {
    setShowChecksForTest(showChecks());
    const first = (await call('get_show_check')).value;
    expect(acknowledgeShowItem(first.items[1].key)).toBe(true);
    const v = (await call('get_show_check')).value;
    expect(v.items.map((i: { id: string; acknowledged: boolean }) => [i.id, i.acknowledged])).toEqual([['p', false], ['w', true], ['n', false]]);
    expect(v.counts).toMatchObject({ problem: 1, warning: 0, acknowledged: 1 });
    expect(v.verdict).toBe('NOT READY');
  });

  it('every fix target goes to the show tool as it is: the view comes forward with no notes', async () => {
    setShowChecksForTest(showChecks());
    const { items } = (await call('get_show_check')).value as { items: { fix: { show?: object } | null; also?: { show?: object } }[] };
    const targets = items.flatMap((i) => [i.fix?.show, i.also?.show]).filter((t): t is object => !!t);
    expect(targets).toHaveLength(4);
    for (const t of targets) {
      const r = await call('show', t as Record<string, unknown>);
      expect([t, r.isError, r.value.notes]).toEqual([t, false, []]);
    }
    // the first: Song 2's TC OFFSET field in the SET LIST
    expect(items[0].fix!.show).toEqual({ setList: useApp.getState().songs[1].id, setListTc: true });
    expect(useApp.getState()).toMatchObject({ drawer: true, songMenu: 1, tcEditSong: 1 });
  });

  it('the real checks, in a show with everything on: every target they give — fixes, second buttons, subjects — goes to the show tool as it is', async () => {
    const undo = busyShow();
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: vi.fn((name: string, args: unknown[]) => BUSY_HOST(name, args)) } };
    try {
      setShowChecksForTest(null);
      const v = (await call('get_show_check', { refresh: true })).value as { items: { id: string; fix: { show?: object; mcp?: string } | null; also?: { show?: object } }[] };
      expect(v.items.length).toBeGreaterThanOrEqual(10);
      // the busy show's OVERRIDE [0.42.0]: its fix shows the row, and names the MCP call that releases it — SHOW CHECK never does
      expect(v.items.find((i) => i.id === 'rt-override-standing')?.fix).toMatchObject({ show: { route: expect.stringMatching(/^busy\d+$/) }, mcp: expect.stringMatching(/^set_route_override \{"id":"busy\d+","value":null\}$/) });
      const report = lastShowReport()!;
      const targets = [
        ...v.items.flatMap((i) => [i.fix?.show, i.also?.show]),
        ...report.items.flatMap((i) => [i.fix?.show, i.also?.show, ...i.subjects.map((s) => s.fix?.show)]),
        ...report.notChecked.map((n) => n.fix?.show),
      ].filter((t): t is object => !!t);
      const unique = [...new Map(targets.map((t) => [JSON.stringify(t), t])).values()];
      expect(unique.length).toBeGreaterThanOrEqual(15);
      for (const t of unique) {
        const r = await call('show', t as Record<string, unknown>);
        expect([t, r.isError, r.isError ? r.value : r.value.notes]).toEqual([t, false, []]);
      }
    } finally { undo(); delete window.__JUCE__; }
  });

  it('machine: this computer\'s readings behind the machine findings — the load, the drives, the pauses, the engine; null where not read [0.40.0]', async () => {
    const undo = busyShow();
    window.__JUCE__ = { backend: { emitEvent: vi.fn(), addEventListener: vi.fn(), invoke: vi.fn((name: string, args: unknown[]) => BUSY_HOST(name, args)) } };
    try {
      setShowChecksForTest(null);
      const v = (await call('get_show_check', { refresh: true })).value;
      expect(v.machine.cpu).toMatchObject({ lastMinute: 97, last10s: 98, now: 99, peak: 100, cores: 8 });
      expect(v.machine.drives[0]).toMatchObject({ drive: 'C: (Windows)', kind: 'fixed', present: true, freeBytes: 1.5 * 1024 ** 3 });
      expect(v.machine.drives[0].uses).toContain('home');
      expect(v.machine.pauses.count).toBeGreaterThanOrEqual(1);
      expect(v.machine.pauses.longestMs).toBe(1500);
      expect(v.machine.host).toMatchObject({ samples: 25, medianMs: 500, oscInDropped: 12 });
      expect(v.machine.capture).toMatchObject({ gaps: 6, loadPct: 50 });
      expect(v.machine.essentia).toEqual({ cpuPct: 120, droppedSec: 1 });
    } finally { undo(); delete window.__JUCE__; }
    // the browser: no load, no drives (nothing to ask), the window's readings still there
    resetShowCheckForTest();
    setShowChecksForTest(null);
    const b = (await call('get_show_check', { refresh: true })).value;
    expect(b.machine).toMatchObject({ cpu: null, drives: null, capture: null, ltcOut: null, essentia: null, busyWith: [] });
    expect(b.machine.pauses).toMatchObject({ count: 0, whileYouEdited: 0, whileLoading: 0, whileChecking: 0, rateSkips: [] });
    const tool = ((await handleMcpRequest('tools/list', undefined)) as { tools: { name: string; description: string }[] }).tools.find((t) => t.name === 'get_show_check')!;
    expect(tool.description).toMatch(/machine holds this computer's readings behind the machine findings/);
  });

  it('no project: NO SHOW; a project still opening: refused, saying why', async () => {
    useProject.setState({ started: false });
    expect((await call('get_show_check')).value).toEqual({ verdict: 'NO SHOW', note: 'create or open a project first' });
    expect((await call('get_show_check', { refresh: true })).value).toEqual({ verdict: 'NO SHOW', note: 'create or open a project first' });
    useProject.setState({ started: true, loading: true });
    const opening = await call('get_show_check');
    expect(opening.isError).toBe(true);
    expect(opening.value).toMatch(/still opening/);
  });

  it('refuses an unknown argument, with a warn line in the LOG', async () => {
    const r = await call('get_show_check', { area: 'TIMECODE' });
    expect(r).toEqual({ isError: true, value: 'unknown argument: area' });
    expect(mcpLines().at(-1)).toMatchObject({ level: 'warn' });
    expect(mcpLines().at(-1)!.msg).toMatch(/^get_show_check \{"area":"TIMECODE"\} · refused: unknown argument: area/);
    expect((await call('get_show_check', { refresh: 'yes' })).value).toBe('refresh must be true or false');
  });

  it('refresh: a deep run that is not the operator\'s; a second refresh straight after runs again; a plain read re-checks after 35 s', async () => {
    const seen: { deep: boolean; operator: boolean }[] = [];
    let found = false;
    setShowChecksForTest([def({ run: (c) => { seen.push({ deep: c.deep, operator: c.operator }); return found ? { detail: 'Something changed after the last check, and this one sees it.', fix: null } : null; } })]);
    const first = (await call('get_show_check', { refresh: true })).value;
    expect(seen).toEqual([{ deep: true, operator: false }]);
    expect(first).toMatchObject({ verdict: 'OK', deep: true });
    const rev = useShowCheck.getState().reportRev;
    // an edit straight after it: the next refresh is a run of its own, never the finished one handed back
    found = true;
    const again = (await call('get_show_check', { refresh: true })).value;
    expect(seen).toEqual([{ deep: true, operator: false }, { deep: true, operator: false }]);
    expect(useShowCheck.getState().reportRev).toBeGreaterThan(rev);
    expect(again).toMatchObject({ verdict: 'NEEDS ATTENTION', ageSec: 0 });
    expect(Date.parse(again.checkedAt)).toBeGreaterThanOrEqual(Date.parse(first.checkedAt));
    found = false;
    seen.length = 0;
    await call('get_show_check', { refresh: true });
    // a plain read takes the last result while it is fresh, and checks again (a normal run) once it is older than 35 s
    useShowCheck.setState({ report: { ...lastShowReport()!, checkedAt: Date.now() - 30000 } });
    expect((await call('get_show_check')).value.ageSec).toBe(30);
    expect(seen).toHaveLength(1);
    useShowCheck.setState({ report: { ...lastShowReport()!, checkedAt: Date.now() - 36000 } });
    expect((await call('get_show_check')).value).toMatchObject({ ageSec: 0, deep: false });
    expect(seen).toEqual([{ deep: true, operator: false }, { deep: false, operator: false }]);
  });

  it('a model polling it is one LOG line counting the calls', async () => {
    clearLog();                                                         // (the earlier cases' reads count on their own line)
    for (let k = 0; k < 3; k++) await call('get_show_check');
    expect(mcpLines()).toHaveLength(1);
    expect(mcpLines()[0].msg).toMatch(/^get_show_check · \d+ ms ×3$/);
  });

  it('FOLLOW THE MODEL: the first read opens SHOW CHECK (never the LOG); polling never brings it back over the operator\'s work [0.41.0]', async () => {
    resetFollowReads();
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('showcheck')).toBe(false);
    await call('get_show_check');
    await vi.waitFor(() => expect(isOpen('showcheck')).toBe(true));
    expect(isOpen('log')).toBe(false);                                  // a read never opens the LOG
    // the operator brings another panel forward
    useApp.getState().addPanel('log', 1200, 800);
    useApp.getState().focusFloat('log');
    const z = useApp.getState().dock.floats.showcheck!.z;
    expect(z).toBeLessThan(useApp.getState().dock.zTop);
    await call('get_show_check');
    await new Promise((r) => setTimeout(r, 20));
    expect(useApp.getState().dock.floats.showcheck!.z).toBe(z);
    expect(useApp.getState().dock.floats.log!.z).toBe(useApp.getState().dock.zTop);
    // and closed by the operator, polling it leaves it closed
    useApp.getState().closePanel('showcheck');
    for (let k = 0; k < 3; k++) await call('get_show_check');
    await new Promise((r) => setTimeout(r, 20));
    expect(isOpen('showcheck')).toBe(false);
  });
});

describe('show › setList', () => {
  it('opens the SET LIST, a song\'s ⋯ menu and its TC OFFSET field; refuses a song that is not in the set list', async () => {
    const ids = useApp.getState().songs.map((s) => s.id);
    expect((await call('show', { setList: '' })).value).toMatchObject({ setList: '', notes: [] });
    expect(useApp.getState()).toMatchObject({ drawer: true, songMenu: -1 });
    expect((await call('show', { setList: ids[2], setListTc: true })).value).toMatchObject({ setList: ids[2], notes: [] });
    expect(useApp.getState()).toMatchObject({ drawer: true, songMenu: 2, tcEditSong: 2 });
    const gone = await call('show', { setList: 'song_nope' });
    expect(gone).toEqual({ isError: true, value: 'no song "song_nope" in the set list — get_project lists them' });
    expect((await call('show', { setList: 3 })).isError).toBe(true);
    expect((await call('show', { setListTc: true })).isError).toBe(true);
    expect((await call('show', { setList: '', setListTc: true })).isError).toBe(true);
    expect((await call('show', { setList: ids[0], setListTc: 'yes' })).isError).toBe(true);
    expect(useApp.getState()).toMatchObject({ songMenu: 2, tcEditSong: 2 });
  });
});
