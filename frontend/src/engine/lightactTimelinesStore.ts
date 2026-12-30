/**
 * CREATE TIMELINES in the LIGHTACT BRIDGE panel: the plan for every song of the set list against the project the panel
 * has read, the user's picks (which timeline a song goes into, where new ones go), the job and its result. The rules are
 * in lightactTimelines.ts; the project, the helper and READ / OPEN are the panel's own (lightactStore.ts).
 *
 * Everything this does is on screen and in the LOG: the plan before anything is written, the job's stages, and one LOG
 * line for the export plus one per timeline it made or changed.
 */
import { create } from 'zustand';
import { songDataFor } from './state';
import { useApp } from '@/store/app';
import { lightactRunner, readProject, songContext, useLightAct } from './lightactStore';
import { samePath } from './lightactExport';
import { cueClock, planTimelines, runTimelinesJob, tcStartOf, type TemplateChoice, type TimelineChoice, type TimelineSong, type TimelinesJobState, type TimelinesPlan, type TimelinesResult } from './lightactTimelines';
import { openInLightAct } from './lightactHelper';
import { useAppInfo } from './appInfo';
import { useProject } from './projectStore';
import { setLightactExe, usePrefs } from '@/persist/prefs';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import type { LaCatalog } from './lightactTypes';
import { useSettings } from '@/settings/settings';
import { fpsRational } from '@/time/smpte';
import { planRetime, runRetimeJob, type OrderTop, type RetimePlan, type RetimeResult } from './lightactRetime';

/** 3600 → 01:00:00 (whole seconds; a Start TC with frames shows its seconds) */
const tcLabel = (s: number) => { const t = Math.round(s * 1000) / 1000; const p = (n: number) => String(Math.floor(n)).padStart(2, '0'); return Number.isInteger(t) ? `${p(t / 3600)}:${p((t % 3600) / 60)}:${p(t % 60)}` : `${t.toFixed(3)} s`; };

export interface TimelinesUiState {
  /** the panel shows CREATE TIMELINES instead of the bindings */
  open: boolean;
  /** per song: AUTO, NEW, a timeline id, or SKIP */
  choices: Record<string, TimelineChoice>;
  /** where new timelines go (null = the plan's default: the template's group) */
  groupId: number | null;
  /** NEW TIMELINES FROM [0.60.0]: AUTO (the timeline named Template), LightAct's blank timeline, or a timeline by id */
  template: TemplateChoice;
  /** the song whose cues are listed */
  expanded: string | null;
  job: { state: TimelinesJobState; progress: number; message: string } | null;
  result: TimelinesResult | null;
  /** TIMECODE & ORDER [0.59.12]: the panel shows it instead of CREATE TIMELINES */
  mode: 'create' | 'retime';
  /** which end of each group the songs start at: the LAST song on top (Cole's), the first, or no new order */
  top: OrderTop;
  retimeResult: RetimeResult | null;
}

export const useLightActTimelines = create<TimelinesUiState>(() => ({ open: false, choices: {}, groupId: null, template: 'auto', expanded: null, job: null, result: null, mode: 'create', top: 'last', retimeResult: null }));
const set = (patch: Partial<TimelinesUiState>) => useLightActTimelines.setState(patch);
let abort: AbortController | null = null;

export const TIMELINES_RUNNING: readonly TimelinesJobState[] = ['validating', 'backing_up', 'writing_copy'];
/** CREATE TIMELINES or TIMECODE & ORDER writes a project of the show now */
export const timelinesRun = (): boolean => { const job = useLightActTimelines.getState().job; return !!job && TIMELINES_RUNNING.includes(job.state); };
export const TIMELINES_BUSY = 'The LIGHTACT BRIDGE is writing a project: wait until it is done.';

export function showTimelines(open: boolean): void { set({ open, mode: 'create', job: null }); }
/** TIMECODE & ORDER [0.59.12] in the panel (or back to the bindings). */
export function showRetime(open: boolean): void { set({ open, mode: 'retime', job: null }); }
export function setOrderTop(top: OrderTop): void { set({ top }); }
export function setTimelineChoice(songId: string, choice: TimelineChoice): void { set({ choices: { ...useLightActTimelines.getState().choices, [songId]: choice } }); }
export function setTimelineGroup(groupId: number | null): void { set({ groupId }); }
/** NEW TIMELINES FROM: the template new timelines are copied from (or LightAct's blank timeline). */
export function setTimelineTemplate(template: TemplateChoice): void { set({ template }); }
export function expandTimelineSong(songId: string | null): void { set({ expanded: useLightActTimelines.getState().expanded === songId ? null : songId }); }

/** The sections a song plays by: the operator's edits, else the analysis' (as MCP's EARSHOT tools read them). */
function sectionsOf(songId: string) {
  const d = songDataFor(songId);
  return d.sections || d.analysis?.sections || [];
}

/** The timeline a song's EXPORT bindings for this project aim at: its session in the panel, else its saved preset. */
function boundTimeline(songId: string, catalog: LaCatalog): number | null {
  const s = useLightAct.getState();
  const live = s.songId === songId ? s.preset : s.sessions[songId]?.preset;
  const saved = (songDataFor(songId).lightactPresets ?? []).find((p) => samePath(p.projectPath, catalog.project_path ?? ''));
  return (live ?? saved)?.destination.timelineId || null;
}

/** Every song of the set list as CREATE TIMELINES sees it, in set-list order. */
export function timelineSongs(catalog: LaCatalog): TimelineSong[] {
  // (a FILLER [0.58.0] has no length to lay a timeline out on: its LightAct timeline is the user's own, started by its cue)
  return useApp.getState().songs.filter((song) => !song.filler).map((song) => {
    // the analysis' length when the song was opened this session, else the decoded one (songContext's rule)
    const dur = songContext(song.id)?.duration ?? song.dur ?? 0;
    // the song's TC offset as its timeline's Start TC (tcStartOf): LightAct holds it in seconds (01:00:00:00 = 3600.0,
    // measured); frames count at the project's nominal rate - only whole seconds were measured in LightAct
    const tc = tcStartOf(song.tcOffset, fpsRational(useSettings.getState().set.fps).nominal);
    return { id: song.id, name: song.name, durationSeconds: dur, sections: sectionsOf(song.id), boundTimelineId: boundTimeline(song.id, catalog), tcOffset: song.tcOffset, tcStartSeconds: tc.seconds, ...(tc.error ? { tcError: tc.error } : {}) };
  });
}

/** The plan for the project the panel has read, with the user's picks — null with no project. */
export function currentTimelinesPlan(): TimelinesPlan | null {
  const catalog = useLightAct.getState().catalog;
  if (!catalog) return null;
  const t = useLightActTimelines.getState();
  return planTimelines({ catalog, songs: timelineSongs(catalog), choices: t.choices, groupId: t.groupId, template: t.template });
}

/** CREATE TIMELINES: the plan as it stands, through the helper's transaction — a verified backup, then a new project beside the original. */
export async function runCreateTimelines(): Promise<void> {
  const t = useLightActTimelines.getState();
  const catalog = useLightAct.getState().catalog;
  if (!catalog || (t.job && TIMELINES_RUNNING.includes(t.job.state))) return;
  const plan = currentTimelinesPlan();
  if (!plan) return;
  abort = new AbortController();
  set({ job: { state: 'validating', progress: 0, message: 'checking the plan against the project' }, result: null });
  const result = await runTimelinesJob({ runner: lightactRunner(), catalog, plan, appVersion: useAppInfo.getState().version || 'dev', projectName: useProject.getState().name || 'Untitled show',
    signal: abort.signal, onState: (state, progress, message) => set({ job: { state, progress, message } }) });
  set({ result, job: { state: result.state, progress: 1, message: result.error?.message ?? 'project copy created' } });
  if (result.state === 'complete' && result.artifacts) {
    const made = result.timelines.filter((x) => x.action === 'create').length;
    const changed = result.timelines.length - made;
    const cues = result.timelines.reduce((n, x) => n + x.cues.filter((c) => c.action !== 'keep').length + x.removed.length, 0);
    log('info', 'keyframes', `LightAct · CREATE TIMELINES · ${made} timeline${made === 1 ? '' : 's'} made, ${changed} updated, ${cues} section${cues === 1 ? '' : 's'} written → ${result.artifacts.outputPath} · backup ${result.artifacts.backupPath} · every section within ${(result.maxErrorSeconds * 1e6).toFixed(1)} µs of the song's`);
    for (const x of result.timelines) {
      const n = (a: string) => x.cues.filter((c) => c.action === a).length;
      log('info', 'keyframes', x.action === 'create'
        ? `LightAct · ${x.song} → new timeline "${x.name}"${x.template_name !== undefined ? ` from "${x.template_name}" (${x.layers?.length ?? 0} layer${x.layers?.length === 1 ? '' : 's'}, ${x.tracks ?? 0} tracks${x.connections?.length ? `, ${x.connections.length} layer connection${x.connections.length === 1 ? '' : 's'}` : ''})` : ''} · ${cueClock(x.length_seconds)} · ${x.cues.length} section${x.cues.length === 1 ? '' : 's'}${x.tc_start_seconds > 0 ? ` · Start TC ${tcLabel(x.tc_start_seconds)}` : ''}`
        : `LightAct · ${x.song} → "${x.name}" · ${n('add')} section${n('add') === 1 ? '' : 's'} added, ${n('update')} changed, ${n('keep')} kept, ${x.removed.length} removed${x.adopted !== null ? ' · LightAct\'s default Section 1 taken over' : ''}${x.tc_start_seconds > 0 ? ` · Start TC ${tcLabel(x.tc_start_seconds)}` : ''}`);
    }
  } else if (result.error) {
    log('warn', 'keyframes', `LightAct · CREATE TIMELINES · ${result.error.code} · ${result.error.message}`);
  }
  if (result.state === 'stale' && catalog.project_path) void readProject(catalog.project_path);
}

export function cancelTimelines(): void { abort?.abort(); }

/** TIMECODE & ORDER [0.59.12]: the plan for the project the panel has read — null with no project. */
export function currentRetimePlan(): RetimePlan | null {
  const catalog = useLightAct.getState().catalog;
  if (!catalog) return null;
  const t = useLightActTimelines.getState();
  return planRetime({ catalog, songs: timelineSongs(catalog), choices: t.choices, top: t.top });
}

/** TIMECODE & ORDER: every Start TC and each group's order as planned, through the same transaction — a verified backup, then a new project. */
export async function runRetime(): Promise<void> {
  const t = useLightActTimelines.getState();
  const catalog = useLightAct.getState().catalog;
  if (!catalog || (t.job && TIMELINES_RUNNING.includes(t.job.state))) return;
  const plan = currentRetimePlan();
  if (!plan) return;
  abort = new AbortController();
  set({ job: { state: 'validating', progress: 0, message: 'checking the plan against the project' }, retimeResult: null });
  const result = await runRetimeJob({ runner: lightactRunner(), catalog, plan, appVersion: useAppInfo.getState().version || 'dev', projectName: useProject.getState().name || 'Untitled show',
    signal: abort.signal, onState: (state, progress, message) => set({ job: { state, progress, message } }) });
  set({ retimeResult: result, job: { state: result.state, progress: 1, message: result.error?.message ?? 'project copy created' } });
  if (result.state === 'complete' && result.artifacts) {
    const moved = result.changes.filter((c) => c.kind === 'timeline').length;
    const ordered = result.changes.filter((c) => c.kind === 'order').length;
    log('info', 'keyframes', `LightAct · TIMECODE & ORDER · ${moved} Start TC${moved === 1 ? '' : 's'} moved, ${ordered} group${ordered === 1 ? '' : 's'} put in set-list order → ${result.artifacts.outputPath} · backup ${result.artifacts.backupPath} · nothing else of the project changed`);
    for (const c of result.changes) {
      if (c.kind === 'timeline') {
        const others = c.moved.length - 1;
        log('info', 'keyframes', `LightAct · ${c.song} → "${c.name}" · Start TC ${c.tc_from_seconds === null ? 'none' : tcLabel(c.tc_from_seconds)} → ${tcLabel(c.tc_start_seconds)}${others > 0 ? ` · ${others} later section${others === 1 ? '' : 's'} moved with it` : ''}`);
      } else {
        log('info', 'keyframes', `LightAct · group "${c.group || c.group_id}" · top to bottom: ${c.names.join(', ')}`);
      }
    }
  } else if (result.error) {
    log('warn', 'keyframes', `LightAct · TIMECODE & ORDER · ${result.error.code} · ${result.error.message}`);
  }
  if (result.state === 'stale' && catalog.project_path) void readProject(catalog.project_path);
}

/** the new project of the last write in the mode on screen */
const copyPath = (): string | undefined => {
  const t = useLightActTimelines.getState();
  return (t.mode === 'retime' ? t.retimeResult : t.result)?.artifacts?.outputPath;
};

/** READ IT: the panel follows the new project, so the next plan is made against what was written. */
export async function readTimelinesCopy(): Promise<void> {
  const out = copyPath();
  if (out) await readProject(out);
}

/** Start LightAct on the new project — separate from the export, with the LightAct the user pointed at. Nothing is closed, nothing plays. */
export async function openTimelinesCopy(): Promise<void> {
  const out = copyPath();
  if (!out) return;
  let exe = usePrefs.getState().lightactExe || '';
  if (!exe) {
    if (!isNative()) return;
    try { exe = (await invoke<string>('pickFile', ['The LightAct program (LightAct.exe)', '*.exe', 'C:\\Program Files'])) || ''; } catch { exe = ''; }
    if (!exe) return;
    setLightactExe(exe);
  }
  const done = await openInLightAct(exe, out);
  if (!done.ok) { log('warn', 'keyframes', `LightAct did not start: ${done.error || 'unknown reason'}`); if (/Choose the LightAct program/.test(done.error || '')) setLightactExe(''); return; }
  log('info', 'keyframes', `LightAct started on ${out} — nothing was closed and nothing plays until you press play there`);
}
