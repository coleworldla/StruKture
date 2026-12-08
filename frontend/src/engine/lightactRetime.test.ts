/**
 * TIMECODE & ORDER [0.59.12] — the plan (each song's Start TC now → then, each group's order with the LAST song on top),
 * the helper's bundle and its receipt; then end to end through the REAL helper (scripts/lightact) into a project LightAct
 * 4.16.5 saved, where CREATE TIMELINES blocks `samplesong` (sections made by hand) and this does not. The end-to-end part
 * runs wherever a `python` is on the PATH.
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HelperError, type HelperRunner } from './lightactJob';
import { planRetime, retimeBundle, retimeReceiptMatches, runRetimeJob, syncedStartOf, type HelperRetimeChange } from './lightactRetime';
import { planTimelines, type TimelineSong } from './lightactTimelines';
import type { ExportErrorCode, LaCatalog, LaCue } from './lightactTypes';

const cue = (id: number, name: string, seconds: number, tc_mode = 0, tc_seconds = 0, ours = false): LaCue => ({ id, osc_id: id + 1, name, seconds, length: 10, numbers: null, ours, tc_mode, tc_seconds });
const CATALOG = {
  schema: 'lightact.curve-targets.v1', project_sha256: 'x', project_path: 'C:\\Show\\Show.la', lightact_version: '4.16.5-0-g99f45723d', writer_version: '4.16.5-0-g99f45723d', notes: [],
  groups: [{ id: 1, name: 'Show', timelines: [{ id: 2, name: 'Pre-show' }, { id: 10, name: 'Alpha' }, { id: 11, name: 'Bravo' }, { id: 12, name: 'Charlie' }] }],
  timelines: [
    { group_id: 1, group: 'Show', timeline_id: 2, name: 'Pre-show', length_seconds: 60, cues: [cue(3, 'Section 1', 0)] },
    { group_id: 1, group: 'Show', timeline_id: 10, name: 'Alpha', length_seconds: 200, cues: [cue(20, 'intro', 0, 1, 3600), cue(22, 'drop', 60, 1, 3660), cue(24, 'outro', 120)] },
    { group_id: 1, group: 'Show', timeline_id: 11, name: 'Bravo', length_seconds: 200, cues: [cue(30, 'Section 1', 0)] },
    { group_id: 1, group: 'Show', timeline_id: 12, name: 'Charlie', length_seconds: 200, cues: [cue(40, 'a', 0), cue(42, 'b', 50, 1, 9000)] },
  ],
  timeline_format: { measured: true, evidence: null, builds: ['4.16.5-0-g99f45723d'], writable: true, time_tolerance: { relative: 2 ** -24, absolute: 1e-8 }, note: null },
} as unknown as LaCatalog;
const song = (id: string, name: string, tc = 0, tcOffset = ''): TimelineSong => ({ id, name, durationSeconds: 200, sections: [], tcStartSeconds: tc, tcOffset });
// the set list as re-ordered: Bravo first, then Alpha, a song with no timeline, Charlie last
const SONGS = [song('b', 'Bravo', 3600, '01:00:00:00'), song('a', 'Alpha', 7200, '02:00:00:00'), song('d', 'Delta', 10800, '03:00:00:00'), song('c', 'Charlie', 14400, '04:00:00:00')];

describe('TIMECODE & ORDER — the plan', () => {
  it('where a timeline\'s Start TC is: on its first section, none, only on a later one, or not read', () => {
    expect(syncedStartOf(CATALOG.timelines![1].cues)).toEqual({ state: 'first', seconds: 3600, later: [CATALOG.timelines![1].cues![1]] });
    expect(syncedStartOf(CATALOG.timelines![2].cues).state).toBe('none');
    expect(syncedStartOf(CATALOG.timelines![3].cues).state).toBe('later');
    expect(syncedStartOf(null).state).toBe('unread');
    expect(syncedStartOf([cue(1, 'x', 0, 2, 5)]).state).toBe('unread');
  });

  it('each song: its timeline\'s Start TC moved to its TC offset, set where it had none; no timeline, or a Start TC only on a later section, is blocked with why', () => {
    const plan = planRetime({ catalog: CATALOG, songs: SONGS });
    expect(plan.songs.map((p) => [p.song, p.action, p.timelineName, p.fromSeconds, p.toSeconds])).toEqual([
      ['Bravo', 'set', 'Bravo', null, 3600], ['Alpha', 'retime', 'Alpha', 3600, 7200], ['Delta', 'blocked', '', null, 10800], ['Charlie', 'blocked', 'Charlie', null, 14400],
    ]);
    expect(plan.songs[1].alsoMoves).toEqual(['drop']);
    expect(plan.songs[2].reason).toBe('no timeline in LightAct carries it yet — CREATE TIMELINES makes one');
    expect(plan.songs[3].reason).toMatch(/has its Start TC on a later section \("b"\), not on its first/);
    expect([plan.retimes, plan.writable]).toEqual([2, true]);
    // already right: KEEP; no TC offset: SKIP, its Start TC left as it is
    const kept = planRetime({ catalog: CATALOG, songs: [song('a', 'Alpha', 3600, '01:00:00:00'), song('b', 'Bravo')] });
    expect(kept.songs.map((p) => [p.action, p.reason ?? ''])).toEqual([['keep', ''], ['skip', 'the song has no TC offset — its timeline\'s Start TC is left as it is']]);
  });

  it('the order: the set list\'s timelines with the LAST song on top (or the first), the others below as they were — or left alone', () => {
    const last = planRetime({ catalog: CATALOG, songs: SONGS });
    expect(last.groups.map((g) => [g.group, g.after.map((x) => x.name), g.changes])).toEqual([['Show', ['Charlie', 'Alpha', 'Bravo', 'Pre-show'], true]]);
    expect(last.groups[0].after.map((x) => x.song ?? null)).toEqual(['Charlie', 'Alpha', 'Bravo', null]);
    const first = planRetime({ catalog: CATALOG, songs: SONGS, top: 'first' });
    expect(first.groups[0].after.map((x) => x.name)).toEqual(['Bravo', 'Alpha', 'Charlie', 'Pre-show']);
    expect(planRetime({ catalog: CATALOG, songs: SONGS, top: 'off' }).groups).toEqual([]);
    // a group already in that order (the songs' timelines on top, the others below) is left as it is
    const ordered = { ...CATALOG, groups: [{ ...CATALOG.groups[0], timelines: [10, 11, 12, 2].map((id) => CATALOG.groups[0].timelines.find((x) => x.id === id)!) }] } as LaCatalog;
    const already = planRetime({ catalog: ordered, songs: [song('a', 'Alpha'), song('b', 'Bravo'), song('c', 'Charlie')], top: 'first' });
    expect([already.groups[0].changes, already.reorders]).toEqual([false, 0]);
    // a group with no song's timeline in it is never re-ordered
    expect(planRetime({ catalog: CATALOG, songs: [song('z', 'Zulu', 3600)] }).groups).toEqual([]);
  });

  it('the helper\'s bundle, and the receipt it must give back', () => {
    const plan = planRetime({ catalog: CATALOG, songs: SONGS });
    const bundle = retimeBundle(plan);
    expect(bundle).toEqual({
      timelines: [
        { song: 'Bravo', song_id: 'b', action: 'retime', group_id: 1, timeline_id: 11, timeline_name: 'Bravo', tc_start_seconds: 3600, tc_from_seconds: null },
        { song: 'Alpha', song_id: 'a', action: 'retime', group_id: 1, timeline_id: 10, timeline_name: 'Alpha', tc_start_seconds: 7200, tc_from_seconds: 3600 },
      ],
      timeline_order: [{ group_id: 1, timeline_ids: [12, 10, 11, 2] }],
    });
    const done: HelperRetimeChange[] = [
      { kind: 'timeline', action: 'retime', song: 'Bravo', song_id: 'b', group_id: 1, timeline_id: 11, name: 'Bravo', tc_start_seconds: 3600, tc_from_seconds: null, moved: [] },
      { kind: 'timeline', action: 'retime', song: 'Alpha', song_id: 'a', group_id: 1, timeline_id: 10, name: 'Alpha', tc_start_seconds: 7200, tc_from_seconds: 3600, moved: [] },
      { kind: 'order', group_id: 1, group: 'Show', before: [2, 10, 11, 12], after: [12, 10, 11, 2], names: [] },
    ];
    expect(retimeReceiptMatches(bundle, done)).toBe(true);
    expect(retimeReceiptMatches(bundle, done.slice(0, 2))).toBe(false);
    expect(retimeReceiptMatches(bundle, [done[0], { ...done[1], tc_start_seconds: 7201 } as HelperRetimeChange, done[2]])).toBe(false);
    expect(retimeReceiptMatches(bundle, [done[0], done[1], { ...done[2], after: [12, 11, 10, 2] } as HelperRetimeChange])).toBe(false);
  });
});

// ---- end to end, through the real helper ----

const PYTHON = process.env.STRUKTURE_HELPER_PYTHON || 'python';
const HELPER_DIR = resolve(__dirname, '../../../scripts/lightact');
const HELPER = join(HELPER_DIR, 'strukture_lightact.py');
const SAMPLE = join(HELPER_DIR, 'tests', 'samples', 'la_timeline_sample_4_edited.la');
const hasPython = spawnSync(PYTHON, ['--version']).status === 0 && existsSync(HELPER) && existsSync(SAMPLE);

let root = '';
let jobs = 0;
const helper: HelperRunner = {
  available: async () => ({ ok: true }),
  readText: async (path) => readFileSync(path, 'utf8'),
  run: async <T,>(request: Record<string, unknown>, o: Parameters<HelperRunner['run']>[1] = {}) => {
    const dir = join(root, 'jobs', String(++jobs));
    mkdirSync(dir, { recursive: true });
    for (const [name, text] of Object.entries(o.files ?? {})) writeFileSync(join(dir, name), text, 'utf8');
    const resolved = Object.fromEntries(Object.entries(request).map(([k, v]) => [k, v && typeof v === 'object' && '$file' in (v as object) ? join(dir, (v as { $file: string }).$file) : v]));
    writeFileSync(join(dir, 'request.json'), JSON.stringify(resolved), 'utf8');
    const run = spawnSync(PYTHON, [HELPER, '--request', join(dir, 'request.json'), '--result', join(dir, 'result.json')], { encoding: 'utf8' });
    if (run.status !== 0) throw new HelperError('INTERNAL', `helper exited ${run.status}: ${run.stderr}`);
    const answer = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8')) as { ok: boolean; result: T; error?: { code: ExportErrorCode; message: string; detail: Record<string, unknown> } };
    if (!answer.ok) throw new HelperError(answer.error!.code, answer.error!.message, answer.error!.detail);
    return answer.result;
  },
};

describe.skipIf(!hasPython)('TIMECODE & ORDER end to end through the real helper, into a project LightAct saved', () => {
  let la = '';
  let source: Buffer;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'strukture-latc-'));
    mkdirSync(join(root, 'Show'));
    la = join(root, 'Show', 'Show.la');
    copyFileSync(SAMPLE, la);
    source = readFileSync(la);
  });
  afterAll(() => { if (root) rmSync(root, { recursive: true, force: true }); });

  it('moves the Start TCs, puts the timelines in set-list order (the last song on top), and plans again to nothing — samplesong\'s own sections untouched', async () => {
    const catalog = await helper.run<LaCatalog>({ command: 'catalog', project: la });
    // the set list: Timeline 1 first, samplesong last (it was 01:00:00:00, now 03:00:00:00)
    const songs = [song('one', 'Timeline 1', 7200, '02:00:00:00'), song('sample', 'samplesong', 10800, '03:00:00:00')];
    expect(planTimelines({ catalog, songs }).songs[1].action).toBe('blocked');            // CREATE TIMELINES: sections made by hand
    const plan = planRetime({ catalog, songs });
    expect(plan.songs.map((p) => [p.song, p.action, p.fromSeconds, p.toSeconds])).toEqual([['Timeline 1', 'set', null, 7200], ['samplesong', 'retime', 3600, 10800]]);
    expect(plan.groups.map((g) => g.after.map((x) => x.name))).toEqual([['samplesong', 'Timeline 1']]);

    const out = await runRetimeJob({ runner: helper, catalog, plan, appVersion: 'test', projectName: 'Show' });
    expect(out.error).toBeUndefined();
    expect([out.state, out.asPlanned]).toEqual(['complete', true]);
    expect(readFileSync(la).equals(source)).toBe(true);
    expect(readFileSync(out.artifacts!.backupPath).equals(source)).toBe(true);

    const after = await helper.run<LaCatalog>({ command: 'catalog', project: out.artifacts!.outputPath });
    expect(after.groups[0].timelines.map((x) => x.name)).toEqual(['samplesong', 'Timeline 1']);
    const sample = after.timelines!.find((x) => x.timeline_id === 28)!;
    const was = catalog.timelines!.find((x) => x.timeline_id === 28)!;
    expect(sample.cues!.map((c) => [c.name, c.seconds, c.length, c.ours, c.tc_mode, c.tc_seconds])).toEqual(was.cues!.map((c, i) => [c.name, c.seconds, c.length, c.ours, c.tc_mode, i === 0 ? 10800 : c.tc_seconds]));
    expect(after.timelines!.find((x) => x.timeline_id === 2)!.cues![0]).toMatchObject({ tc_mode: 1, tc_seconds: 7200 });
    const again = planRetime({ catalog: after, songs });
    expect([again.retimes, again.reorders, again.songs.map((p) => p.action)]).toEqual([0, 0, ['keep', 'keep']]);
  });
});
