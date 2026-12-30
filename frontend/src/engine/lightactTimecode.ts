/**
 * MATCH TIMECODE [0.72.0] — the set list's TC offsets beside the Start TCs of the project LightAct has open, song by song,
 * and one button each way: SET LIST → LIGHTACT and LIGHTACT → SET LIST.
 *
 * LightAct's API can neither read nor set a Start TC. So LightAct saves a copy of what it has open and StruKture reads that;
 * and what goes to LightAct goes into such a copy, by TIMECODE & ORDER's own rules (lightactRetime.ts: the first section's
 * Start TC, and the later ones by the same amount), which LightAct then opens. The order of the timelines stays, and so does
 * the show file. Only a timeline that is surely the song's is touched, the same one the row plays for it.
 */
import { create } from 'zustand';
import type { TransportApp } from '@/settings/transportPresets';
import { useSettings } from '@/settings/settings';
import { useApp, type Song } from '@/store/app';
import { log } from '@/log/log';
import { basename, dirname, join } from '@/persist/fs';
import { fpsRational } from '@/time/smpte';
import { useAppInfo } from './appInfo';
import { useTransport } from './clock';
import { matchOf, holdLightactApi, useLightactApi } from './lightactApiStore';
import { samePath } from './lightactExport';
import { inHandWords, projectInHand, takeProject } from './lightactInHand';
import { planRetime, runRetimeJob, syncedStartOf } from './lightactRetime';
import { carryBindings, exportRuns, lightactRunner, readProject, sameShow, useLightAct } from './lightactStore';
import { tcStartOf, type TimelineChoice } from './lightactTimelines';
import { TIMELINES_RUNNING, timelineSongs, useLightActTimelines } from './lightactTimelinesStore';
import { caughtUp, copyPathFor, linkBlocked, openInOpenLightact, removeCopy, saveCopy } from './lightactTransfer';
import type { LaCatalog } from './lightactTypes';
import { useProject } from './projectStore';

export type TimecodeStep = 'saving' | 'reading' | 'writing' | 'opening';
/** What LightAct had, song by song: the Start TC of its timeline (s; null: none), or why nothing can be done with it. */
export interface LaTimecodes { project: string; songs: Record<string, { timeline: string; seconds: number | null; why: string }> }
export interface TimecodeUi { step: TimecodeStep | null; said: { ok: boolean; text: string } | null; read: LaTimecodes | null }
export const useLightactTimecode = create<TimecodeUi>(() => ({ step: null, said: null, read: null }));
const set = (patch: Partial<TimecodeUi>) => useLightactTimecode.setState(patch);

export interface TimecodeRow {
  songId: string; song: string; timeline: string;
  /** as labels; '' = none */
  setList: string; lightact: string;
  /** out: nothing can be matched for this song, `why` says it */
  state: 'same' | 'differs' | 'out';
  why: string;
  /** the set list has nothing for LightAct */
  none?: boolean;
}

const p2 = (n: number) => String(n).padStart(2, '0');
/** LightAct's seconds as a TC offset, frames at the project's nominal rate: the way back of tcStartOf. '' when it is no time of day. */
export function tcLabelOf(seconds: number, fps: string): string {
  const { nominal, df } = fpsRational(fps), frames = Math.round(seconds * nominal);
  if (!Number.isFinite(frames) || frames < 0 || frames >= 86400 * nominal) return '';
  const all = Math.floor(frames / nominal), s = all % 60, m = Math.floor(all / 60) % 60;
  // drop-frame has no label :00 and :01 at a minute, but for each tenth
  const f = df && s === 0 && m % 10 ? Math.max(2, frames % nominal) : frames % nominal;
  return `${p2(Math.floor(all / 3600))}:${p2(m)}:${p2(s)}${df ? ';' : ':'}${p2(f)}`;
}

/** The set list as it is now beside what was read of LightAct. */
export function timecodeRows(read: LaTimecodes | null, songs: readonly Song[], fps: string): TimecodeRow[] {
  if (!read) return [];
  const { nominal } = fpsRational(fps);
  return songs.filter((s) => !s.filler).map((s) => {
    const la = read.songs[s.id], mine = tcStartOf(s.tcOffset, nominal), setList = (s.tcOffset ?? '').trim();
    // (a TC offset of zero is none to LightAct: TIMECODE & ORDER leaves such a timeline alone)
    const none = !mine.error && !mine.seconds;
    const row = { songId: s.id, song: s.name, timeline: la?.timeline ?? '', setList, lightact: la?.seconds == null ? '' : tcLabelOf(la.seconds, fps) };
    if (!la) return { ...row, state: 'out', why: 'was not in the set list when LightAct was read' };
    if (la.why) return { ...row, state: 'out', why: la.why };
    if (la.seconds !== null && !row.lightact) return { ...row, state: 'out', why: 'its Start TC in LightAct is no time of day' };
    if (none && la.seconds === null) return { ...row, state: 'out', why: 'has no timecode in either' };
    // the same frame is the same time: LightAct holds seconds, the set list frames (and drop-frame has minutes with no label of their own)
    const same = !mine.error && !!setList && la.seconds !== null && (Math.abs(la.seconds - mine.seconds) * nominal < 0.5 || tcLabelOf(mine.seconds, fps) === row.lightact);
    return { ...row, state: same ? 'same' : 'differs', why: same ? '' : mine.error ?? '', none };
  });
}
/** What each button would change. Neither ever empties the other side. */
export const toLightact = (rows: readonly TimecodeRow[]) => rows.filter((r) => r.state === 'differs' && !r.none && !r.why);
export const toSetList = (rows: readonly TimecodeRow[]) => rows.filter((r) => r.state === 'differs' && r.lightact);
const rowsNow = () => timecodeRows(useLightactTimecode.getState().read, useApp.getState().songs, useSettings.getState().set.fps);

/** The LIGHTACT BRIDGE writes a project of the show now */
const bridgeWrites = () => { const job = useLightActTimelines.getState().job; return exportRuns() || (!!job && TIMELINES_RUNNING.includes(job.state)); };

/** Why it cannot be done now, in words; '' when it can. */
export function timecodeBlocked(): string {
  const other = projectInHand();
  if (other === 'SEND TO OPEN LIGHTACT') return inHandWords(other);
  return linkBlocked() || (bridgeWrites() ? 'The LIGHTACT BRIDGE is writing a project: wait until it is done.' : '') || (useTransport.getState().playing ? 'Stop StruKture first: LightAct saves and opens a project for this.' : '');
}

const OTHER_SHOW = 'Another show was opened in StruKture meanwhile. Nothing more was sent to LightAct.';

/** Each song's timeline is the one the row has for it, never a guess of the export's own. */
function choicesOf(app: TransportApp): Record<string, TimelineChoice> {
  return Object.fromEntries(useApp.getState().songs.filter((s) => !s.filler).map((s) => [s.id, matchOf(app, s.id)?.timeline?.id ?? 'skip']));
}

function readingOf(catalog: LaCatalog, project: string, choices: Record<string, TimelineChoice>): LaTimecodes {
  const infos = new Map((catalog.timelines ?? []).map((t) => [t.timeline_id, t]));
  // the rules of what may be written are TIMECODE & ORDER's; a TC offset that is missing or odd is the set list's own matter here
  const plan = planRetime({ catalog, songs: timelineSongs(catalog).map((s) => ({ ...s, tcError: undefined, tcStartSeconds: s.tcStartSeconds || 1 })), choices, top: 'off' });
  // (a song that came into the set list since has no choice, and the plan would guess one)
  return { project, songs: Object.fromEntries(plan.songs.filter((p) => choices[p.songId] !== undefined).map((p) => [p.songId, {
    timeline: p.timelineName, seconds: p.timelineId === null ? null : syncedStartOf(infos.get(p.timelineId)?.cues ?? null).seconds,
    why: choices[p.songId] === 'skip' ? 'has no sure timeline in LightAct: pick it under ▾ SONGS' : p.action === 'blocked' ? p.reason ?? 'cannot be read' : '',
  }])) };
}

/** One press, from its first step to its last: the steps on screen, the copy gone, one line of how it ended. */
async function press(title: string, work: (o: { project: string; copy: string; left: () => void }) => Promise<string>): Promise<void> {
  if (useLightactTimecode.getState().step) return;
  const why = timecodeBlocked();
  if (why) { set({ said: { ok: false, text: why } }); return; }
  const release = holdLightactApi(), done = takeProject('MATCH TIMECODE'), project = useLightactApi.getState().project!.path, copy = copyPathFor(project);
  const songs = useApp.getState().songs.map((s) => s.id);
  const left = () => { if (!useApp.getState().songs.some((s) => songs.includes(s.id))) throw new Error(OTHER_SHOW); };
  let said: TimecodeUi['said'] = null;
  try {
    set({ step: 'saving', said: null });
    await saveCopy(project, copy);
    left();
    const text = await work({ project, copy, left });
    if (text) { said = { ok: true, text }; log('info', 'lightact', `${title} · ${text}`); }
  } catch (e) {
    said = { ok: false, text: (e as Error).message };
    log('warn', 'lightact', `${title} · ${said.text}`);
  } finally {
    await removeCopy(copy);
    done();
    release();
    set({ step: null, said });
  }
}

/** MATCH TIMECODE: reads the Start TCs of what LightAct has open, unsaved changes too. */
export function readTimecodes(app: TransportApp): Promise<void> {
  return press('MATCH TIMECODE', async ({ project, copy, left }) => {
    set({ step: 'reading' });
    const choices = choicesOf(app), catalog = await lightactRunner().run<LaCatalog>({ command: 'catalog', project: copy });
    left();
    set({ read: readingOf(catalog, project, choices) });
    return '';
  });
}

/** SET LIST → LIGHTACT: each Start TC that differs, into a new project that LightAct opens. */
export function setListToLightact(app: TransportApp): Promise<void> {
  const title = 'SET LIST → LIGHTACT';
  return press(title, async ({ project, copy, left }) => {
    set({ step: 'reading' });
    // read again: LightAct may have been changed since
    const choices = choicesOf(app), catalog = await lightactRunner().run<LaCatalog>({ command: 'catalog', project: copy });
    left();
    set({ read: readingOf(catalog, project, choices) });
    const rows = rowsNow(), todo = toLightact(rows), ids = new Set(todo.map((r) => r.songId));
    if (!todo.length) return 'Nothing to change: LightAct has the set list\'s timecode for every song that can be matched.';

    set({ step: 'writing' });
    const songs = timelineSongs(catalog);
    const plan = planRetime({ catalog, songs, choices: Object.fromEntries(songs.map((s) => [s.id, ids.has(s.id) ? choices[s.id] : 'skip'])), top: 'off' });
    const job = await runRetimeJob({ runner: lightactRunner(), catalog, plan, appVersion: useAppInfo.getState().version || 'dev', projectName: useProject.getState().name || 'Untitled show' });
    const out = job.artifacts?.outputPath;
    if (job.state !== 'complete' || !out) throw new Error(job.error?.message ?? 'The new project was not written. Nothing was sent.');
    left();

    set({ step: 'opening' });
    await openInOpenLightact({ project, copy, out, byHand: 'Open it in LightAct yourself.', stillWanted: left });
    for (const r of todo) log('info', 'lightact', `${title} · ${r.song} → "${r.timeline}" · Start TC ${r.lightact || 'none'} → ${r.setList}`);
    // the LIGHTACT BRIDGE goes on with the show it reads, bindings included; and a song that has its timeline by them keeps it
    const reads = useLightAct.getState().catalog?.project_path, there = join(dirname(project.replace(/\\/g, '/')), basename(out));
    if (reads && sameShow(reads, out) && !bridgeWrites()) await readProject(out);
    carryBindings(project, there);
    await caughtUp(out);
    const read = useLightactTimecode.getState().read!, { nominal } = fpsRational(useSettings.getState().set.fps);
    set({ read: { project: there, songs: { ...read.songs, ...Object.fromEntries(todo.map((r) => [r.songId, { timeline: r.timeline, seconds: tcStartOf(r.setList, nominal).seconds, why: '' }])) } } });
    return `LightAct has ${basename(out)} open, with ${todo.length} Start TC${todo.length === 1 ? '' : 's'} from the set list.`;
  });
}

/** LIGHTACT → SET LIST: each TC offset that differs, as it was read. The old ones are in the LOG. */
export function lightactToSetList(): void {
  if (useLightactTimecode.getState().step) return;
  const why = timecodeBlocked();
  if (why) { set({ said: { ok: false, text: why } }); return; }
  if (!readIsCurrent(useLightactTimecode.getState().read, useLightactApi.getState().project?.path)) { set({ said: { ok: false, text: 'LightAct has another project open by now: press READ LIGHTACT first.' } }); return; }
  const todo = toSetList(rowsNow());
  for (const r of todo) {
    useApp.getState().setSongTcOffset(useApp.getState().songs.findIndex((s) => s.id === r.songId), r.lightact);
    log('info', 'set list', `LIGHTACT → SET LIST · ${r.song} · TC offset ${r.setList || 'none'} → ${r.lightact}`);
  }
  set({ said: { ok: true, text: todo.length ? `The set list has ${todo.length} TC offset${todo.length === 1 ? '' : 's'} from LightAct. The old ones are in the LOG.` : 'Nothing to change: the set list has LightAct\'s timecode already.' } });
}

/** What was read is of the project LightAct has open. */
export const readIsCurrent = (read: LaTimecodes | null, open: string | undefined): boolean => !!read && !!open && samePath(read.project, open);
