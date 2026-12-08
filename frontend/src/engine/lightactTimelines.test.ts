import { describe, expect, it } from 'vitest';
import { cleanName, colourOf, cueClock, defaultGroup, matchTimeline, nameKey, planTimelines, receiptMatches, reconcileCues, runTimelinesJob, sectionCues, tcStartOf, templateLayers, templateOf, timelineEntries, timelineNameFor, toleranceOf, type HelperTimelineChange, type TimelineSong } from './lightactTimelines';
import { HelperError, type HelperRunner } from './lightactJob';
import type { Section } from './analysis';
import type { LaCatalog, LaCue, LaTimelineInfo } from './lightactTypes';

const BUILD = '4.16.5-0-g99f45723d';
const TOL = { relative: 2 ** -24, absolute: 1e-8 };
const sec = (name: string, start: number, color = '#3366ff'): Section => ({ name, start, end: start + 10, e: 0, color });
/** a LightAct section as the helper reads it: StruKture's unless `ours` is false */
const cue = (id: number, name: string, seconds: number, length: number, o: Partial<LaCue> = {}): LaCue => ({ id, osc_id: id + 1, name, seconds, length, numbers: [-1, -1, -1], ours: true, tc_seconds: 0, tc_mode: 0, ...o });

/**
 * Show › Fathom (10, 180 s: StruKture's Intro 0–20, Verse 20–180) · Strata (20, 200 s: LightAct's untouched default
 * Section 1) · Encore (30, 150 s: sections made by hand) · pixel_map › fpixelmap (40, 60 s: default Section 1)
 */
function catalog(o: { measured?: boolean; timelines?: Partial<Record<number, Partial<LaTimelineInfo>>> } = {}): LaCatalog {
  const measured = o.measured ?? true;
  const info = (group_id: number, group: string, timeline_id: number, name: string, length: number, cues: LaCue[], adoptable: number | null = null): LaTimelineInfo =>
    ({ group_id, group, timeline_id, name, length_seconds: measured ? length : null, cues: measured ? cues : null, adoptable: measured ? adoptable : null, ...(o.timelines?.[timeline_id] ?? {}) });
  return {
    schema: 'lightact.curve-targets.v1', project_path: 'C:/Show/Show.la', project_sha256: 'a'.repeat(64), lightact_version: BUILD, writer_version: BUILD, notes: [],
    groups: [{ id: 1, name: 'Show', timelines: [{ id: 10, name: 'Fathom', tracks: [] }, { id: 20, name: 'Strata', tracks: [] }, { id: 30, name: 'Encore', tracks: [] }] },
      { id: 5, name: 'pixel_map', timelines: [{ id: 40, name: 'fpixelmap', tracks: [] }] }],
    timelines: [
      info(1, 'Show', 10, 'Fathom', 180, [cue(9001, 'Intro', 0, 20), cue(9003, 'Verse', 20, 160)]),
      info(1, 'Show', 20, 'Strata', 200, [cue(332, 'Section 1', 0, 200, { ours: false })], 332),
      info(1, 'Show', 30, 'Encore', 150, [cue(501, 'intro', 0, 50, { ours: false, tc_mode: 1, tc_seconds: 3600 }), cue(503, 'outro', 50, 100, { ours: false })]),
      info(5, 'pixel_map', 40, 'fpixelmap', 60, [cue(6, 'Section 1', 0, 60, { ours: false })], 6),
    ],
    timeline_format: measured ? { measured: true, evidence: 'samples', builds: [BUILD], writable: true, time_tolerance: TOL, note: null }
      : { measured: false, evidence: null, builds: [], writable: false, time_tolerance: null, note: 'LightAct\'s timeline and section records have not been measured for this build.' },
  } as LaCatalog;
}
const song = (id: string, name: string, sections: Section[], durationSeconds = 187.25, o: Partial<TimelineSong> = {}): TimelineSong => ({ id, name, durationSeconds, sections, boundTimelineId: null, ...o });

describe('CREATE TIMELINES — names and sections', () => {
  it('names a new timeline like its song, without the timecode tail', () => {
    expect(timelineNameFor('STRATA_TC_01150000')).toBe('STRATA');
    expect(timelineNameFor('Bend and Break')).toBe('Bend and Break');
    expect(timelineNameFor(' Strata _TC_01150000')).toBe('Strata');
    expect(cueClock(83.25)).toBe('1:23.250');
    expect(matchTimeline(catalog(), 'FATHOM_TC_01450000')).toMatchObject({ timelineId: 10 });
  });

  it('gives the helper names it takes unchanged', () => {
    expect(cleanName('  Verse\u0085 1\t\u0007 ')).toBe('Verse 1');
    expect(cleanName('x'.repeat(300))).toHaveLength(200);
    expect(colourOf('#ff8000')).toEqual([1, 128 / 255, 0]);
    expect(colourOf('nope')).toBeUndefined();
  });

  it('makes LightAct sections of the song\'s: back to back from 0, the later of two at one moment, none in the last millisecond', () => {
    const { cues, dropped } = sectionCues([sec('VERSE', 12.5), sec('INTRO', 0.0004), sec('', 30), sec('merged', 40), sec('CHORUS', 40.0004), sec('OUTRO', 187.2495)], 187.25);
    expect(cues.map((c) => [c.name, c.seconds, c.end])).toEqual([['INTRO', 0, 12.5], ['VERSE', 12.5, 30], ['Section 3', 30, 40.0004], ['CHORUS', 40.0004, 187.25]]);
    expect(cues[1].color).toEqual(colourOf('#3366ff'));
    expect(dropped.map((d) => d.name)).toEqual(['merged', 'OUTRO']);
  });

  it('a song whose first section starts later gets a Start section before it; a song with none gets one over all of it', () => {
    expect(sectionCues([sec('Verse', 2.5)], 100).cues.map((c) => [c.name, c.seconds, c.end])).toEqual([['Start', 0, 2.5], ['Verse', 2.5, 100]]);
    expect(sectionCues([], 100, 'Fathom').cues.map((c) => [c.name, c.seconds, c.end])).toEqual([['Fathom', 0, 100]]);
  });

  it('pairs StruKture\'s sections by name, then in order; removes what no section asks for; returns the hand-made ones apart', () => {
    const existing = [cue(1, 'Intro', 0, 10), cue(2, 'House', 10, 10, { ours: false }), cue(3, 'Verse', 20, 70), cue(4, 'Bridge', 90, 60), cue(5, 'Outro', 150, 30)];
    const wanted = [{ name: 'Intro', seconds: 0, end: 24 }, { name: 'Verse', seconds: 24, end: 60 }, { name: 'Chorus', seconds: 60, end: 180 }];
    const r = reconcileCues(wanted, existing);
    expect(r.cues.map((c) => [c.name, c.action, c.cueId])).toEqual([['Intro', 'update', 1], ['Verse', 'update', 3], ['Chorus', 'update', 4]]);
    expect(r.cues[2].was).toEqual({ name: 'Bridge', seconds: 90, length: 60 });
    expect(r.removed.map((c) => c.id)).toEqual([5]);
    expect(r.hand.map((c) => c.id)).toEqual([2]);
  });
});

describe('CREATE TIMELINES — the plan', () => {
  it('updates the timeline that carries the song, creates the rest; sections are kept when LightAct already holds them', () => {
    const plan = planTimelines({ catalog: catalog(), songs: [song('a', 'FATHOM_TC_01450000', [sec('Intro', 0), sec('Verse', 20), sec('Chorus', 61.25)], 180), song('b', 'Anchor', [sec('Intro', 0), sec('Drop', 12.5)], 187.25, { tcOffset: '01:15:00:00', tcStartSeconds: 4500 })] });
    expect(plan.groupId).toBe(1);
    const [fathom, anchor] = plan.songs;
    expect([fathom.action, fathom.why, fathom.timelineId]).toEqual(['update', 'name', 10]);
    expect(fathom.cues.map((c) => [c.name, c.action, c.end])).toEqual([['Intro', 'keep', 20], ['Verse', 'update', 61.25], ['Chorus', 'add', 180]]);
    expect([anchor.action, anchor.timelineName, anchor.lengthSeconds, anchor.tcStartSeconds, anchor.tcOffset]).toEqual(['create', 'Anchor', 187.25, 4500, '01:15:00:00']);
    expect([plan.creates, plan.updates, plan.cueWrites, plan.writable]).toEqual([1, 1, 4, true]);
    expect(timelineEntries(plan)).toEqual([
      { song: 'FATHOM_TC_01450000', song_id: 'a', action: 'update', group_id: 1, timeline_id: 10, timeline_name: 'Fathom', tc_start_seconds: 0,
        cues: [{ name: 'Intro', seconds: 0, cue_id: 9001 }, { name: 'Verse', seconds: 20, cue_id: 9003 }, { name: 'Chorus', seconds: 61.25, color: colourOf('#3366ff') }], remove: [] },
      { song: 'Anchor', song_id: 'b', action: 'create', group_id: 1, name: 'Anchor', length_seconds: 187.25, tc_start_seconds: 4500,
        cues: [{ name: 'Intro', seconds: 0, color: colourOf('#3366ff') }, { name: 'Drop', seconds: 12.5, color: colourOf('#3366ff') }] },
    ]);
  });

  it('a timeline that already holds the song\'s sections, as LightAct keeps the time, needs nothing written', () => {
    const c = catalog({ timelines: { 10: { cues: [cue(9001, 'Intro', 0, Math.fround(100.1)), cue(9003, 'Verse', Math.fround(100.1), Math.fround(180 - Math.fround(100.1)))] } } });
    const plan = planTimelines({ catalog: c, songs: [song('a', 'Fathom', [sec('Intro', 0), sec('Verse', 100.1)], 180)] });
    expect(Math.abs(Math.fround(100.1) - 100.1)).toBeGreaterThan(1e-6);
    expect(plan.songs[0].cues.map((x) => x.action)).toEqual(['keep', 'keep']);
    expect([plan.updates, plan.cueWrites]).toEqual([0, 0]);
    expect(timelineEntries(plan)).toEqual([]);
    // a Start TC the song has and the section has not is a change
    const tc = planTimelines({ catalog: c, songs: [song('a', 'Fathom', [sec('Intro', 0), sec('Verse', 100.1)], 180, { tcStartSeconds: 3600, tcOffset: '01:00:00:00' })] });
    expect(tc.songs[0].cues.map((x) => x.action)).toEqual(['update', 'keep']);
  });

  it('takes over LightAct\'s untouched default section — and blocks a timeline with sections made by hand', () => {
    const [strata, encore] = planTimelines({ catalog: catalog(), songs: [song('a', 'Strata', [sec('Intro', 0), sec('Drop', 32)], 200), song('b', 'Encore', [sec('Intro', 0)], 150)] }).songs;
    expect([strata.action, strata.cues.map((c) => [c.name, c.action, c.cueId ?? null, !!c.adopt])]).toEqual(['update', [['Intro', 'update', 332, true], ['Drop', 'add', null, false]]]);
    expect(encore.action).toBe('blocked');
    expect(encore.reason).toMatch(/"Encore" has sections made by hand \(intro, outro\)/);
    expect(encore.handCues.map((c) => c.name)).toEqual(['intro', 'outro']);
  });

  it('a Start TC typed on LightAct\'s default section is never replaced; the same TC is taken over (review 2)', () => {
    const typed = { 20: { cues: [cue(332, 'Section 1', 0, 200, { ours: false, tc_mode: 1, tc_seconds: 3600 })] } };
    const none = planTimelines({ catalog: catalog({ timelines: typed }), songs: [song('a', 'Strata', [sec('Intro', 0)], 200)] }).songs[0];
    expect(none.action).toBe('blocked');
    expect(none.reason).toMatch(/Section 1 \(3600 s\) was set by hand and is not the song's \(none\)/);
    const same = planTimelines({ catalog: catalog({ timelines: typed }), songs: [song('a', 'Strata', [sec('Intro', 0)], 200, { tcStartSeconds: 3600, tcOffset: '01:00:00:00' })] }).songs[0];
    expect([same.action, same.cues[0].adopt]).toEqual(['update', true]);
  });

  it('a TC offset this cannot write blocks that song only (review 2)', () => {
    expect(tcStartOf('01:00:00:00', 30)).toEqual({ seconds: 3600 });
    expect(tcStartOf('01:00:00:15', 30)).toEqual({ seconds: 3600.5 });
    expect(tcStartOf('', 30)).toEqual({ seconds: 0 });
    expect(tcStartOf('25:00:00:00', 30).error).toMatch(/not a time of day at 30 fps/);
    expect(tcStartOf('01:00:00:45', 30).error).toMatch(/frames below 30/);
    expect(tcStartOf('1h', 30).error).toMatch(/not HH:MM:SS:FF/);
    const plan = planTimelines({ catalog: catalog(), songs: [song('a', 'Late', [], 100, { tcError: tcStartOf('25:00:00:00', 30).error }), song('b', 'New one', [])] });
    expect(plan.songs.map((p) => p.action)).toEqual(['blocked', 'create']);
    expect(plan.songs[0].reason).toMatch(/25:00:00:00.*SKIP the song/);
  });

  it('prefers the timeline the song\'s bindings go to, then its name; a pick wins over both', () => {
    const songs = [song('a', 'Fathom', [], 100, { boundTimelineId: 20 })];
    expect(planTimelines({ catalog: catalog(), songs }).songs[0]).toMatchObject({ action: 'update', why: 'binding', timelineId: 20 });
    expect(planTimelines({ catalog: catalog(), songs, choices: { a: 40 } }).songs[0]).toMatchObject({ action: 'update', why: 'choice', timelineId: 40, groupId: 5 });
    expect(planTimelines({ catalog: catalog(), songs, choices: { a: 'skip' } }).songs[0]).toMatchObject({ action: 'skip' });
    expect(planTimelines({ catalog: catalog(), songs, choices: { a: 99 } }).songs[0]).toMatchObject({ action: 'blocked' });
  });

  it('never makes a second timeline: a name the project has, two songs of one name, two songs on one timeline', () => {
    expect(planTimelines({ catalog: catalog(), songs: [song('a', 'Fathom', [])], choices: { a: 'new' } }).songs[0].reason).toMatch(/already in the project — pick it/);
    expect(planTimelines({ catalog: catalog(), songs: [song('a', 'Intro', []), song('b', 'INTRO_TC_01000000', [])] }).songs.map((p) => p.action)).toEqual(['create', 'blocked']);
    const shared = planTimelines({ catalog: catalog(), songs: [song('a', 'Strata', []), song('b', 'Other', [])], choices: { b: 20 } }).songs;
    expect(shared.map((p) => p.action)).toEqual(['blocked', 'update']);
    expect(shared[0].reason).toMatch(/Other already goes into "Strata"/);
  });

  it('an exact name wins over a loose one, whatever the set-list order', () => {
    const c = catalog();
    c.groups[0].timelines.push({ id: 50, name: 'INFAME', tracks: [] });
    c.timelines!.push({ group_id: 1, group: 'Show', timeline_id: 50, name: 'INFAME', length_seconds: 200, cues: [cue(9101, 'Intro', 0, 30), cue(9102, 'Drop', 30, 170)], adoptable: null });
    const [fame, infame] = planTimelines({ catalog: c, songs: [song('a', 'Fame', [sec('Verse', 0)]), song('b', 'Infame', [sec('Intro', 0), sec('Drop', 30)], 200)] }).songs;
    expect([fame.action, fame.timelineName]).toEqual(['create', 'Fame']);
    expect([infame.action, infame.timelineId, infame.cues.map((x) => x.action)]).toEqual(['update', 50, ['keep', 'keep']]);
    const loose = planTimelines({ catalog: c, songs: [song('a', 'Fame', [])] }).songs[0];
    expect([loose.action, loose.timelineId]).toEqual(['update', 50]);
    expect(loose.notes[0]).toMatch(/found by part of its name — pick it to confirm/);
  });

  it('the _TC_ tail is not part of a name, on either side', () => {
    expect(nameKey('FATHOM_TC_01450000')).toBe(nameKey('Fathom'));
    const c = catalog();
    c.groups[0].timelines[0].name = 'FATHOM_TC_01450000';
    c.timelines![0].name = 'FATHOM_TC_01450000';
    expect(planTimelines({ catalog: c, songs: [song('a', 'Fathom', [])] }).songs[0]).toMatchObject({ action: 'update', timelineId: 10 });
    expect(planTimelines({ catalog: c, songs: [song('a', 'FATHOM_TC_01450000', [])], choices: { a: 'new' } }).songs[0].action).toBe('blocked');
    c.groups[0].timelines.push({ id: 41, name: 'fathom', tracks: [] });
    expect(planTimelines({ catalog: c, songs: [song('a', 'Fathom', [])] }).songs[0].reason).toMatch(/2 timelines carry its name/);
  });

  it('an existing timeline keeps its length: sections after its end are named, a longer one ends on the last section', () => {
    const short = planTimelines({ catalog: catalog({ timelines: { 10: { length_seconds: 30 } } }), songs: [song('a', 'Fathom', [sec('Intro', 0), sec('Verse', 20), sec('Outro', 45)], 50)] }).songs[0];
    expect(short.dropped.map((d) => d.name)).toEqual(['Outro']);
    expect(short.cues.at(-1)?.end).toBe(30);
    expect(short.notes[0]).toMatch(/shorter than the song/);
    const long = planTimelines({ catalog: catalog(), songs: [song('a', 'Fathom', [sec('Intro', 0)], 100)] }).songs[0];
    expect(long.notes).toContain('the timeline (3:00.000) is longer than the song: its last section runs to the timeline\'s end');
  });

  it('a timeline the helper could not read is blocked on the page, not in the export', () => {
    const noLength = planTimelines({ catalog: catalog({ timelines: { 10: { length_seconds: null } } }), songs: [song('a', 'Fathom', []), song('b', 'New one', [])] }).songs;
    expect(noLength.map((p) => p.action)).toEqual(['blocked', 'create']);
    expect(planTimelines({ catalog: catalog({ timelines: { 10: { cues: null } } }), songs: [song('a', 'Fathom', [])] }).songs[0].reason).toMatch(/does not store its sections/);
  });

  it('a song of unknown length, or a project with no group, cannot get a new timeline', () => {
    expect(planTimelines({ catalog: catalog(), songs: [song('a', 'New', [], 0)] }).songs[0].reason).toMatch(/open the song once/);
    expect(planTimelines({ catalog: { ...catalog(), groups: [], timelines: [] } as LaCatalog, songs: [song('a', 'New', [])] }).songs[0].reason).toMatch(/no timeline group/);
  });

  it('a build the format was not measured in: the plan shows and nothing can be written', () => {
    const plan = planTimelines({ catalog: catalog({ measured: false }), songs: [song('a', 'Fathom', [sec('Intro', 0)]), song('b', 'Anchor', [sec('Intro', 0)])] });
    expect(plan.writable).toBe(false);
    expect(plan.songs[0].notes).toContain('its sections are not read yet: every section is shown as a new one');
  });

  it('a group is chosen by where the songs\' timelines are', () => {
    expect(defaultGroup(catalog(), [song('a', 'fpixelmap', [])])).toBe(5);
    expect(defaultGroup(catalog(), [])).toBe(1);
  });
});

describe('CREATE TIMELINES — the job', () => {
  const plan = () => planTimelines({ catalog: catalog(), songs: [song('a', 'Fathom', [sec('Intro', 0), sec('Verse', 22)], 180), song('b', 'Anchor', [sec('Intro', 0), sec('Drop', 12.5)])] });
  const receipt = (entries = timelineEntries(plan())): HelperTimelineChange[] => entries.map((e, k) => ({
    action: e.action, song: e.song, song_id: e.song_id, group_id: e.group_id, timeline_id: e.timeline_id ?? 500 + k, name: e.name ?? e.timeline_name!, length_seconds: e.length_seconds ?? 180,
    tc_start_seconds: e.tc_start_seconds, removed: [], adopted: null,
    cues: e.cues.map((c, i) => ({ name: c.name, seconds: c.seconds, stored_seconds: Math.fround(c.seconds), length_seconds: 1, error_seconds: Math.abs(Math.fround(c.seconds) - c.seconds), cue_id: c.cue_id ?? 600 + i, osc_id: 700 + i, action: c.cue_id ? 'update' : 'add' })),
    max_error_seconds: 0,
  }));
  const runner = (answer: () => unknown, seen: Record<string, unknown>[] = [], files: Record<string, string>[] = []): HelperRunner => ({
    available: async () => ({ ok: true }), readText: async () => '',
    run: async <T,>(request: Record<string, unknown>, o?: { files?: Record<string, string> }) => { seen.push(request); files.push(o?.files ?? {}); return answer() as T; },
  });
  const artifacts = { job_id: 'j', source_path: 'C:/Show/Show.la', source_sha256: 'a'.repeat(64), backup_path: 'C:/Show/Curve Imports/Backups/b.la', backup_sha256: 'a'.repeat(64), output_path: 'C:/Show/Show__curves_j.la', output_sha256: 'c', package_path: 'p', package_sha256: 'p', native_keys_path: 'n', provenance_path: 'v', journal_path: 'l', report_path: 'r' };

  it('sends one export of a bundle with the timelines, pinned to the project that was read', async () => {
    const seen: Record<string, unknown>[] = [], files: Record<string, string>[] = [];
    const out = await runTimelinesJob({ runner: runner(() => ({ ...artifacts, timelines: receipt() }), seen, files), catalog: catalog(), plan: plan(), appVersion: 'test', projectName: 'Show' });
    expect([out.state, out.asPlanned]).toEqual(['complete', true]);
    expect(seen[0]).toMatchObject({ command: 'export', project: 'C:/Show/Show.la', package: { $file: 'package.json' }, provenance: { $file: 'provenance.json' }, expected_project_sha256: 'a'.repeat(64) });
    expect(JSON.parse(files[0]['package.json'])).toEqual({ schema: 'strukture.lightact-curve-bundle.v1', packages: [], timelines: timelineEntries(plan()) });
    expect(JSON.parse(files[0]['provenance.json']).songs.map((s: { song: string; action: string }) => [s.song, s.action])).toEqual([['Fathom', 'update'], ['Anchor', 'create']]);
  });

  it('a receipt that does not list the plan is a failure, with the copy named as not to be used', async () => {
    const wrong = receipt();
    wrong[1].cues[1].name = 'Something else';
    const out = await runTimelinesJob({ runner: runner(() => ({ ...artifacts, timelines: wrong })), catalog: catalog(), plan: plan(), appVersion: 'test', projectName: 'Show' });
    expect([out.state, out.error?.code, out.asPlanned]).toEqual(['failed', 'OUTPUT_PUBLISH_FAILED', false]);
    expect(out.error?.message).toMatch(/Do not use C:\/Show\/Show__curves_j\.la/);
    expect(receiptMatches(timelineEntries(plan()), receipt(), toleranceOf(catalog()))).toBe(true);
  });

  it('a receipt is held to LightAct\'s tolerance, not to the error the helper reports (review 2)', () => {
    const shifted = receipt();
    shifted[1].cues[1] = { ...shifted[1].cues[1], stored_seconds: shifted[1].cues[1].seconds + 2, error_seconds: 2 };
    expect(receiptMatches(timelineEntries(plan()), shifted, toleranceOf(catalog()))).toBe(false);
    const noTc = receipt();
    noTc[0].tc_start_seconds = 60;
    expect(receiptMatches(timelineEntries(plan()), noTc, toleranceOf(catalog()))).toBe(false);
  });

  it('states the error from the song section\'s own start, also when it was written at 0 (review 2)', async () => {
    const p = planTimelines({ catalog: catalog(), songs: [song('b', 'Anchor', [sec('Intro', 0.0004), sec('Drop', 12.5)])] });
    expect(p.songs[0].cues[0]).toMatchObject({ seconds: 0, songSeconds: 0.0004 });
    const out = await runTimelinesJob({ runner: runner(() => ({ ...artifacts, timelines: receipt(timelineEntries(p)) })), catalog: catalog(), plan: p, appVersion: 't', projectName: 'S' });
    expect(out.maxErrorSeconds).toBeCloseTo(0.0004, 9);
  });

  it('writes nothing into a build that was not measured, and maps the helper\'s refusals', async () => {
    const seen: Record<string, unknown>[] = [];
    const unmeasured = await runTimelinesJob({ runner: runner(() => ({}), seen), catalog: catalog({ measured: false }), plan: planTimelines({ catalog: catalog({ measured: false }), songs: [song('b', 'Anchor', [])] }), appVersion: 't', projectName: 'S' });
    expect([unmeasured.state, unmeasured.error?.code, seen.length]).toEqual(['failed', 'UNMEASURED_FORMAT', 0]);
    const stale = await runTimelinesJob({ runner: runner(() => { throw new HelperError('STALE_PROJECT', 'saved again'); }), catalog: catalog(), plan: plan(), appVersion: 't', projectName: 'S' });
    expect([stale.state, stale.error?.code]).toEqual(['stale', 'STALE_PROJECT']);
    const nothing = await runTimelinesJob({ runner: runner(() => ({})), catalog: catalog(), plan: planTimelines({ catalog: catalog(), songs: [song('a', 'Fathom', [sec('Intro', 0), sec('Verse', 20)], 180)] }), appVersion: 't', projectName: 'S' });
    expect([nothing.state, nothing.error?.message]).toEqual(['failed', 'Nothing to write: every timeline already holds its song\'s sections.']);
  });
});

describe('CREATE TIMELINES — NEW TIMELINES FROM a template [0.60.0]', () => {
  /** the catalog with a TEMPLATE timeline (60) in group pixel_map: Audio over its whole 600 s, Notch from 12 s for 30 s */
  const withTemplate = (o: { problem?: string | null; name?: string; extra?: boolean } = {}): LaCatalog => {
    const c = catalog();
    c.groups[1].timelines.push({ id: 60, name: o.name ?? 'TEMPLATE', tracks: [] });
    const layers = [{ name: 'Audio', start: 0, seconds: 600, track: 0 }, { name: 'Notch', start: 12, seconds: 30, track: 1 }];
    c.timelines!.push({ group_id: 5, group: 'pixel_map', timeline_id: 60, name: o.name ?? 'TEMPLATE', length_seconds: 600, cues: [cue(6001, 'Section 1', 0, 600, { ours: false })], adoptable: 6001,
      layers, tracks: 7, template_problem: o.problem ?? null });
    if (o.extra) {
      c.groups[1].timelines.push({ id: 61, name: 'Template', tracks: [] });
      c.timelines!.push({ group_id: 5, group: 'pixel_map', timeline_id: 61, name: 'Template', length_seconds: 60, cues: [], adoptable: null, layers: [], tracks: 3, template_problem: null });
    }
    return c;
  };

  it('AUTO copies the timeline named Template into its group, and the entries name it', () => {
    const plan = planTimelines({ catalog: withTemplate(), songs: [song('a', 'Anchor', [sec('Intro', 0)], 187.25), song('b', 'FATHOM', [sec('Intro', 0)], 180)] });
    expect([plan.template?.id, plan.template?.name, plan.templateNote, plan.templateProblem, plan.groupId]).toEqual([60, 'TEMPLATE', null, null, 5]);
    expect(plan.songs.map((p) => [p.action, p.template?.name ?? null])).toEqual([['create', 'TEMPLATE'], ['update', null]]);
    expect(timelineEntries(plan)[0]).toMatchObject({ action: 'create', group_id: 5, name: 'Anchor', template_id: 60, template_name: 'TEMPLATE' });
    expect(timelineEntries(plan)[1]).not.toHaveProperty('template_id');
    expect(planTimelines({ catalog: withTemplate(), songs: [song('a', 'Anchor', [])], groupId: 1 }).groupId).toBe(1);
  });

  it('LightAct\'s blank timeline is still one pick away', () => {
    const plan = planTimelines({ catalog: withTemplate(), songs: [song('a', 'Anchor', [])], template: 'blank' });
    expect([plan.template, plan.groupId]).toEqual([null, 1]);
    expect(timelineEntries(plan)[0]).not.toHaveProperty('template_id');
    expect(planTimelines({ catalog: catalog(), songs: [song('a', 'Anchor', [])] }).template).toBeNull();
  });

  it('the template is never a song\'s AUTO timeline — by its bindings, its name or part of it', () => {
    const songs = [song('a', 'Temp', []), song('b', 'Bound', [], 100, { boundTimelineId: 60 })];
    const plan = planTimelines({ catalog: withTemplate(), songs });
    expect(plan.songs.map((p) => [p.action, p.timelineName])).toEqual([['create', 'Temp'], ['create', 'Bound']]);
    // with the blank timeline picked, timeline 60 is a timeline like any other: the song bound to it wins it over a loose name
    expect(planTimelines({ catalog: withTemplate(), songs, template: 'blank' }).songs.map((p) => [p.action, p.timelineId])).toEqual([['create', null], ['update', 60]]);
    expect(planTimelines({ catalog: withTemplate(), songs, choices: { a: 60 } }).songs[0]).toMatchObject({ action: 'update', why: 'choice', timelineId: 60 });
  });

  it('a template that cannot be copied: AUTO falls back to the blank timeline and says so; a pick blocks new timelines', () => {
    const auto = planTimelines({ catalog: withTemplate({ problem: 'a layer connection runs from it to another timeline' }), songs: [song('a', 'Anchor', [])] });
    expect([auto.template, auto.songs[0].action]).toEqual([null, 'create']);
    expect(auto.templateNote).toMatch(/"TEMPLATE" cannot be copied as a template: a layer connection runs .* LightAct's blank one/);
    const picked = planTimelines({ catalog: withTemplate({ problem: 'it has no length' }), songs: [song('a', 'Anchor', []), song('b', 'Fathom', [sec('Intro', 0)], 180)], template: 60 });
    expect(picked.songs.map((p) => p.action)).toEqual(['blocked', 'update']);
    expect(picked.songs[0].reason).toMatch(/^NEW TIMELINES FROM: "TEMPLATE" cannot be copied as a template: it has no length/);
    expect(templateOf(withTemplate(), 99).problem).toMatch(/not in this project any more/);
    const two = templateOf(withTemplate({ extra: true }));
    expect([two.template, two.note]).toEqual([null, '2 timelines are named Template — pick one under NEW TIMELINES FROM; until then a new timeline is LightAct\'s blank one']);
    expect(templateOf(withTemplate({ extra: true }), 61).template?.name).toBe('Template');
  });

  it('a layer as long as the template runs the song\'s length; another keeps its place, and says so past the song\'s end', () => {
    const t = templateOf(withTemplate()).template!;
    expect(templateLayers(t, 20)).toEqual([{ name: 'Audio', start: 0, seconds: 20, resized: true, pastEnd: false }, { name: 'Notch', start: 12, seconds: 30, resized: false, pastEnd: true }]);
    expect(templateLayers(t, 187.25)[1].pastEnd).toBe(false);
    const short = planTimelines({ catalog: withTemplate(), songs: [song('a', 'Short one', [], 20)] }).songs[0];
    expect(short.notes).toContain('the template\'s layer "Notch" (0:12.000 → 0:42.000) runs past the song\'s end (0:20.000) — it keeps its place and length');
  });

  it('a receipt has to name the template the entry asked for', () => {
    const plan = planTimelines({ catalog: withTemplate(), songs: [song('a', 'Anchor', [sec('Intro', 0)], 187.25)] });
    const entries = timelineEntries(plan);
    const done: HelperTimelineChange[] = entries.map((e) => ({ action: e.action, song: e.song, song_id: e.song_id, group_id: e.group_id, timeline_id: 900, name: e.name!, length_seconds: 187.25,
      tc_start_seconds: 0, removed: [], adopted: null, max_error_seconds: 0, template_id: 60, template_name: 'TEMPLATE',
      cues: e.cues.map((c, i) => ({ name: c.name, seconds: c.seconds, stored_seconds: c.seconds, length_seconds: 1, error_seconds: 0, cue_id: 950 + i, osc_id: 960 + i, action: 'add' as const })) }));
    expect(receiptMatches(entries, done, toleranceOf(withTemplate()))).toBe(true);
    expect(receiptMatches(entries, done.map((d) => ({ ...d, template_id: undefined })), toleranceOf(withTemplate()))).toBe(false);
    expect(receiptMatches(entries.map((e) => ({ ...e, template_id: undefined, template_name: undefined })), done, toleranceOf(withTemplate()))).toBe(false);
  });
});
