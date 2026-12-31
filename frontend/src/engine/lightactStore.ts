/**
 * UI state of the two LightAct dialogs — NOTCH PARAMETERS… and EXPORT TO LIGHTACT… — and the
 * actions behind their buttons. The rules live in the pure modules (notchProfiles, lightactExport,
 * lightactJob); this file connects them to the live song, the helper and the song's saved presets.
 */
import { create } from 'zustand';
import LightActBakeWorker from './lightactBake.worker?worker&inline';
import { E, songDataFor, type ParameterKind } from './state';
import { useApp } from '@/store/app';
import { useMoods } from './moods';
import { bumpKeyframes } from './keyframes';
import { createParameters, newParamId, type NewParameter } from './parameterGroups';
import { applyBlockRanges, autoBindRows, captureSnapshot, carryPreset, checkTimeline, exportLanes, findTimeline, healRows, isBindable, laneValueOf, moodAmount, optionLabel, moodReach, newPreset, projectLineage, prunePreset, rangeText, rowLayerId, samePath, valueText, type BindingHint, type CheckMood, type HealNote, type TimelineCheck, type TimelineLayer } from './lightactExport';
import { bakeInWorker, HelperError, runLightActBatch, runLightActExport, type BatchResult, type ExportResult, type HelperRunner } from './lightactJob';
import { nativeHelper, openInLightAct } from './lightactHelper';
import { bindingFor, compactProfile, diffProfiles, parameterUsable, storedNormalized, suggestedKind, type NotchComposition, type NotchParameter, type NotchProfile, type ProfileDiff } from './notchProfiles';
import { DEFAULT_COMPONENT_LABELS } from './parameterGroups';
import { markProjectDirty, useProject } from './projectStore';
import { pushUndo } from './notes';
import { markDirty } from './tick';
import { refuseLocked } from './kfGroups';
import { laneKeysFromLightAct, lightActKeysText, playsKeys, type LaControlKeys, type LaneFromLightAct } from './lightactKeys';
import { useAppInfo } from './appInfo';
import { invoke, isNative } from '@/bridge/juce';
import { setLightactExe, usePrefs } from '@/persist/prefs';
import { basename, dirname, fs } from '@/persist/fs';
import { log } from '@/log/log';
import { useSettings } from '@/settings/settings';
import { sendsOverApi, type TransportApp } from '@/settings/transportPresets';
import { transportAddress } from './transportOut';
import { noteOwnLightactPath } from './backupOverlay';
import type { ExportIssue, ExportJobState, LaBindingReport, LaBindingRow, LaCatalog, LaDestination, LaReferenceOption, LaVariable, LightActExportPreset } from './lightactTypes';
import type { OscLinkSong } from './lightactOsc';
import { matchTimeline } from './lightactTimelines';
import { projectInHand } from './lightactInHand';
import { songContextFor, type SongContext } from './songContext';

let runner: HelperRunner = nativeHelper;
/** Tests and the dev page swap the helper (a scripted runner instead of the native bridge). */
export function setLightActRunner(r: HelperRunner | null): void { runner = r ?? nativeHelper; }
/** The helper every LIGHTACT BRIDGE action runs — CREATE TIMELINES (lightactTimelinesStore) takes the same one. */
export function lightactRunner(): HelperRunner { return runner; }

/** The one place a bake worker is made [0.25.0]: EXPORT, EXPORT ALL and the export preview (lightactPreview.ts) all start theirs here. */
export function makeBakeWorker(): Worker {
  return new LightActBakeWorker({ name: 'strukture-lightact-bake' });
}

export interface LightActUiState {
  // NOTCH PARAMETERS…
  notchOpen: boolean;
  notchBusy: boolean;
  notchError: string;
  profile: NotchProfile | null;
  compositionGuid: string;
  /** what a re-import of a block this song already knows changed */
  profileDiff: ProfileDiff | null;
  // EXPORT TO LIGHTACT…
  exportOpen: boolean;
  /**
   * What LightAct saved after the panel read its project [0.25.2]: that file again (`copy` false), or a newer copy of the
   * same show beside it — the copy an export wrote, opened and saved in LightAct (`copy` true). Shown with one button
   * to read it; never read by itself.
   */
  saved: { path: string; name: string; mtimeMs: number; copy: boolean } | null;
  helper: { ok: boolean; reason?: string } | null;
  busy: '' | 'inspecting' | 'binding' | 'reading keys';
  error: string;
  catalog: LaCatalog | null;
  /** the node graph of every layer of the chosen timeline, by layer id */
  reports: Record<number, LaBindingReport | null>;
  preset: LightActExportPreset | null;
  hints: BindingHint[];
  /** what the last read of the layer did to stale rows: followed to a new id, or dropped (shown on the lane) */
  healed: HealNote[];
  /** the bindings this song had never made for THIS project file, brought over from the project it was working in */
  carried: CarryNote | null;
  /** the bindings on the project's OTHER timelines: `preset.rows` is the chosen timeline's only; both are saved */
  parked: LaBindingRow[];
  check: TimelineCheck | null;
  /**
   * the song whose bindings are shown (the LIGHTACT BRIDGE panel's selection; the active song until another is
   * picked). `preset` … `check` above are ITS session; the other songs' wait in `sessions`.
   */
  songId: string | null;
  sessions: Record<string, SongSession>;
  /** songs left out of EXPORT ALL on purpose */
  skipped: string[];
  /** the last export of several songs */
  batch: BatchResult | null;
  job: { state: ExportJobState; progress: number; message: string } | null;
  result: ExportResult | null;
  /** SEND TO OPEN LIGHTACT (lightactSend.ts): what it is doing, and how the last one ended */
  send: { step: SendStep | null; said: { ok: boolean; text: string } | null };
  rev: number;
}
export type SendStep = 'saving' | 'reading' | 'exporting' | 'opening';

/** Which project this song's bindings came from, when this one had none of its own, and how many landed. */
export interface CarryNote { from: string; rows: number }

/** One song's side of the export: its bindings for the project, the graphs of its timeline, what the check says. */
export interface SongSession { preset: LightActExportPreset | null; parked: LaBindingRow[]; reports: Record<number, LaBindingReport | null>; hints: BindingHint[]; healed: HealNote[]; carried: CarryNote | null; check: TimelineCheck | null }
const EMPTY_SESSION: SongSession = { preset: null, parked: [], reports: {}, hints: [], healed: [], carried: null, check: null };

const INITIAL: LightActUiState = {
  notchOpen: false, notchBusy: false, notchError: '', profile: null, compositionGuid: '', profileDiff: null,
  exportOpen: false, saved: null, helper: null, busy: '', error: '', catalog: null, reports: {}, preset: null, hints: [], healed: [], carried: null, parked: [], check: null, songId: null, sessions: {}, skipped: [], batch: null, job: null, result: null, send: { step: null, said: null }, rev: 0,
};

export const useLightAct = create<LightActUiState>(() => ({ ...INITIAL }));
const set = (patch: Partial<LightActUiState>) => useLightAct.setState((s) => ({ ...patch, rev: s.rev + 1 }));
let abort: AbortController | null = null;

const songData = () => (E.songId ? songDataFor(E.songId) : null);

/** The panel's selection while that song is still in the set list, else the active song. */
function viewSongId(): string | null {
  const id = useLightAct.getState().songId;
  return id && useApp.getState().songs.some((x) => x.id === id) ? id : E.songId;
}

/**
 * The song the export works on — the panel's selection, else the active song — with everything the check and the
 * bake need. Lanes and groups come from the song's own data, so a song need not be the one that is playing. Its
 * timing is the analysis' when the song was opened in this session, else its saved tempo map; a song with neither
 * has to be opened once (its beat length is only known from the analysis).
 */
export type { SongContext };
export function songContext(id: string | null = viewSongId()): SongContext | null {
  return id ? songContextFor(id) : null;
}

async function pick(title: string, filter: string, start: string): Promise<string> {
  if (!isNative()) return '';
  try { return (await invoke<string>('pickFile', [title, filter, start])) || ''; } catch { return ''; }
}

// ---------- NOTCH PARAMETERS… ----------

export function openNotchBrowser(): void {
  const known = songData()?.notchProfiles ?? [];
  set({ notchOpen: true, notchError: '', profileDiff: null, profile: useLightAct.getState().profile ?? known[known.length - 1] ?? null });
  void runner.available().then((helper) => set({ helper }));
}
export function closeNotchBrowser(): void { set({ notchOpen: false }); }
export function chooseComposition(guid: string): void { set({ compositionGuid: guid }); }

/** Read a block. The helper opens it as an archive and reads one XML member — the block is never loaded or run. */
export async function inspectNotchBlock(path?: string): Promise<void> {
  const block = path || await pick('Notch block', '*.dfxdll', usePrefs.getState().home);
  if (!block) return;
  set({ notchBusy: true, notchError: '' });
  try {
    const profile = await runner.run<NotchProfile>({ command: 'notch-profile', block });
    const before = (songData()?.notchProfiles ?? []).find((p) => p.source.fileName === profile.source.fileName || p.source.sha256 === profile.source.sha256) ?? null;
    const diff = before && before.source.sha256 !== profile.source.sha256 ? diffProfiles(before, profile) : null;
    const usable = profile.compositions.filter((c) => c.parameters.some(parameterUsable));
    set({ profile, profileDiff: diff, compositionGuid: usable.length === 1 ? usable[0].guid : '', notchBusy: false });
    log('info', 'keyframes', `${profile.source.fileName} · ${profile.compositions.length} compositions · ${profile.compositions.reduce((n, c) => n + c.parameters.filter((p) => p.activeExport).length, 0)} exposed parameters${diff ? ` · a new revision of a block this song knows: ${diff.added.length} added, ${diff.removed.length} removed, ${diff.changed.length} changed — bindings to the old revision need a review` : ''}`);
  } catch (e) {
    set({ notchBusy: false, notchError: (e as Error).message });
    log('warn', 'keyframes', `Notch block · ${(e as Error).message}`);
  }
}

export interface ParameterChoice { parameter: NotchParameter; kind: ParameterKind; labels: string[]; constants: number[] }

/** What "create" would make of a parameter, for the user to review: kind, component labels, explicit constants. */
export function defaultChoice(p: NotchParameter): ParameterChoice {
  const kind = suggestedKind(p);
  const n = p.channels;
  return {
    parameter: p, kind,
    labels: Array.from({ length: n }, (_, i) => (n === 1 ? '' : DEFAULT_COMPONENT_LABELS[i])),
    // the stored value, normalised into the exposed range — a candidate the user sees and may change, not a claimed runtime default
    constants: Array.from({ length: n }, (_, i) => storedNormalized(p, i) ?? 0),
  };
}

/** Create the lanes: exact names, exact identities, explicit constants. No animation is invented — the lanes are empty. */
export function createFromNotch(profile: NotchProfile, composition: NotchComposition, choices: ParameterChoice[]): { created: number; skipped: string[] } {
  const d = songData();
  if (!d) { log('warn', 'keyframes', 'load a song first: parameters belong to a song'); return { created: 0, skipped: [] }; }
  const list: NewParameter[] = choices.filter((c) => parameterUsable(c.parameter)).map((c) => ({
    label: c.parameter.name, kind: c.kind,
    notchBinding: c.parameter.channels > 1 ? { blockSha256: profile.source.sha256, compositionGuid: composition.guid, propertyUniqueId: c.parameter.xmlUniqueId } : undefined,
    components: c.labels.map((label, i) => ({
      label, constantValue: c.constants[i] ?? 0,
      units: '', authoredRange: [c.parameter.range.min ?? 0, c.parameter.range.max ?? 1] as [number, number],
      notchBinding: bindingFor(profile, composition, c.parameter, i),
    })),
  }));
  const out = createParameters(list);
  if (out.created.length) {
    // the profile travels with the song: reopening needs neither the block file nor this machine
    const compact = compactProfile(profile);
    d.notchProfiles = [...(d.notchProfiles ?? []).filter((p) => p.source.sha256 !== compact.source.sha256), compact];
    markProjectDirty('song');
    bumpKeyframes();
  }
  return { created: out.created.length, skipped: out.skipped };
}

// ---------- EXPORT TO LIGHTACT… ----------

function recheck(): void {
  const s = useLightAct.getState();
  const c = songContext();
  if (!s.preset || !c) { set({ check: null }); return; }
  set({ check: checkSong(c, s.catalog, s.reports, s.preset) });
}
function checkSong(c: SongContext, catalog: LaCatalog | null, reports: Record<number, LaBindingReport | null>, preset: LightActExportPreset): TimelineCheck {
  // the live mood faders: the export bakes in what they do, and the check says so (moodIssues)
  const check = checkTimeline({ catalog, reports: reportMap(reports), preset, tracks: c.tracks, groups: c.groups, songDurationSeconds: c.duration, moods: useMoods.getState().moods });
  // what the song's timeline listens on against what StruKture sends [0.26.0]: warnings, after the evaluator issue below
  if (catalog) check.issues.unshift(...addressIssues(c.id, catalog, preset.destination.timelineId, useSettings.getState().set.transportApps || []));
  if (!c.timing) { check.issues.unshift({ code: 'UNSUPPORTED_EVALUATOR', severity: 'error', message: `${c.song.name} has not been opened in this session and has no saved tempo map, so its beat length is not known yet. Open the song once (double-click it in the set list), then come back.` }); check.ok = false; }
  return check;
}
const reportMap = (reports: Record<number, LaBindingReport | null>) => new Map(Object.entries(reports).map(([id, r]) => [Number(id), r]));

// ---------- what LightAct listens on [0.26.0] ----------

/** One command a song sends on an address its timeline does not listen on. */
interface AddressMismatch { cmd: 'play' | 'pause' | 'stop'; sent: string; heard: string; timeline: string }

/**
 * A song's play / pause / stop against the addresses its timeline listens on — the catalog's `playctrl`, LightAct's
 * Control by OSC › Timeline control rows, read from the project. LightAct generates those from the timeline's name or its
 * id when the rows are made and keeps them through a rename, while StruKture's PER-SONG address is built from the song's
 * name: a song bound to a timeline renamed after it (Cole's "Bend and Break" → "Anchor") sends
 * /la/playctrl/timeline/anchor/play to a LightAct listening on …/bendandbreak/play, and nothing plays. Only an address in
 * the NAME form that differs is a mismatch: the id form (/la/playctrl/timeline/<id>/play) is LightAct answering its own
 * id, and whether it also answers the name form is not in the file. Enabled LightAct apps only — a chasing app has
 * nothing sent to it (TC CHASE), one set to API is driven without addresses, an override of '' is not sent — and two apps sending one address are said once.
 */
function addressMismatches(songId: string, catalog: LaCatalog, timelineId: number, apps: readonly TransportApp[]): AddressMismatch[] {
  const timeline = catalog.groups.flatMap((g) => g.timelines).find((t) => t.id === timelineId);
  const heardRows = catalog.playctrl?.find((p) => p.timeline_id === timelineId)?.commands;
  if (!timeline || !heardRows?.length) return [];
  const out: AddressMismatch[] = [];
  for (const cmd of ['play', 'pause', 'stop'] as const) {
    const heard = heardRows.find((c) => c.command === cmd)?.address;
    if (!heard || heard === `/la/playctrl/timeline/${timelineId}/${cmd}`) continue;
    for (const a of apps) {
      if (a.preset !== 'lightact' || !a.on || a.chase || sendsOverApi(a)) continue;
      const sent = transportAddress(a, cmd, songId);
      if (!sent.startsWith('/') || sent === heard || out.some((m) => m.cmd === cmd && m.sent === sent)) continue;
      out.push({ cmd, sent, heard, timeline: timeline.name });
    }
  }
  return out;
}

/**
 * The mismatches as the check's issues: warnings on the song — no row, no lane — that never block an export. They reach
 * the song row's title, the dialog's general notes and, once per song after a read, the LOG. Pure over its arguments.
 */
export function addressIssues(songId: string, catalog: LaCatalog, timelineId: number, apps: readonly TransportApp[]): ExportIssue[] {
  return addressMismatches(songId, catalog, timelineId, apps).map((m) => ({ code: 'OSC_ADDRESS_MISMATCH', severity: 'warning', message: `LightAct listens for ${m.cmd} of "${m.timeline}" on ${m.heard} — StruKture sends ${m.sent} (Settings › TRANSPORT › LightAct, PER-SONG)` }));
}

/** ONE LOG line per song whose transport LightAct would not hear, once every song of the set list is prepared (a read). */
function sayAddressMismatches(): void {
  const s = useLightAct.getState();
  if (!s.catalog?.playctrl?.length) return;
  const all = { ...s.sessions, ...(s.songId ? { [s.songId]: sessionOf(s) } : {}) };
  const apps = useSettings.getState().set.transportApps || [];
  for (const song of useApp.getState().songs) {
    const preset = all[song.id]?.preset;
    const found = preset ? addressMismatches(song.id, s.catalog, preset.destination.timelineId, apps) : [];
    if (found.length) log('warn', 'keyframes', `LightAct · ${song.name}: ${found.map((m) => `${m.cmd} is sent to ${m.sent} but LightAct listens on ${m.heard}`).join('; ')}`);
  }
}

/** Two checks that say the same: the same verdict and the same issues, in the same words. */
const sameCheck = (a: TimelineCheck | null, b: TimelineCheck | null) => !!a && !!b && a.ok === b.ok && a.issues.length === b.issues.length && a.issues.every((x, i) => x.message === b.issues[i].message && x.severity === b.issues[i].severity);

/**
 * What the checks judge changed [0.23.1]: every song's check — the one in view and every session — is made again. A
 * check is made when a song is read and again from the panel's own actions, but what it judges changes elsewhere: a
 * mood fader (a drag, a MIDI controller), the lanes and the parameters (a COLOUR stated where the refusal said, a lane
 * deleted, an undo — the keyframes rev), in the song that is open or in any other. The LIGHTACT BRIDGE panel calls this
 * on both. Only the checks are made again (nothing is read from the helper), and a check that comes out saying the
 * same is left as it was, so a fader ridden through its range or a key dragged on a lane re-renders the export only
 * when what a check says changes.
 */
export function refreshChecks(): void {
  const s = useLightAct.getState();
  if (!s.catalog) return;
  let changed = false;
  const sessions: Record<string, SongSession> = {};
  for (const [id, session] of Object.entries(s.sessions)) {
    const c = session.preset && session.check ? songContext(id) : null;
    const next = c ? checkSong(c, s.catalog, session.reports, session.preset!) : null;
    const differs = !!next && !sameCheck(next, session.check);
    if (differs) changed = true;
    sessions[id] = differs ? { ...session, check: next } : session;
  }
  const c = songContext();
  const view = s.preset && c ? checkSong(c, s.catalog, s.reports, s.preset) : null;
  const viewDiffers = !!view && !sameCheck(view, s.check);
  if (changed || viewDiffers) set({ sessions, ...(viewDiffers ? { check: view } : {}) });
}

// Settings › TRANSPORT changes what StruKture sends, and the address warning follows at once [0.26.0]: when the transport
// apps change (by reference), every check is made again — the song in view and every prepared session — so typing the
// heard address over as a song's PER-SONG override clears its row and its note without a read of the project.
useSettings.subscribe((s, prev) => { if (s.set.transportApps !== prev.set.transportApps) refreshChecks(); });

/**
 * A mood that is up, and what it reshapes: `lanes` in `songs` across the songs of ONE export — EXPORT ALL's, or the
 * running export's — and `alone`, the song in view when only THIS SONG ONLY can take it (EXPORT ALL leaves it out).
 * The two exports are alternatives, so `alone` is never part of the count.
 */
export interface BakedMood { name: string; amount: string; lanes: number; songs: string[]; alone?: { song: string; lanes: number } }

/**
 * For the LIGHTACT BRIDGE panel's line: each mood that is up and reshapes a lane with a binding, across the songs an
 * export would take — said before anything is exported. The count is what EXPORT ALL takes (batchSongs: bindings, a
 * check that passes, not left out) and nothing else; the song in view, when EXPORT ALL leaves it out but THIS SONG
 * ONLY can take it, is said on its own (`alone`) — it used to be added to EXPORT ALL's songs, a total of two exports
 * that are alternatives, which no export bakes (Fathom left out of EXPORT ALL read 2 lanes in Fathom and Strata, and
 * EXPORT ALL took one lane, THIS SONG ONLY another). A song whose check refuses it goes nowhere and is not counted
 * (its own check still names the mood). With `ids`, the songs of the one export that is running, and no `alone`.
 * Empty when no mood is up.
 */
export function bakedMoods(s: LightActUiState = useLightAct.getState(), moods: readonly CheckMood[] = useMoods.getState().moods, ids?: readonly string[]): BakedMood[] {
  const all = { ...s.sessions, ...(s.songId ? { [s.songId]: sessionOf(s) } : {}) };
  const by = new Map<CheckMood, BakedMood>();
  const entry = (mood: CheckMood) => by.get(mood) ?? by.set(mood, { name: mood.name, amount: moodAmount(mood.weight), lanes: 0, songs: [] }).get(mood)!;
  /** What each mood that is up reshapes in one song: the lanes that go out with it (a binding that is not left out). */
  const reach = (id: string) => {
    const session = all[id];
    const c = session?.check ? songContext(id) : null;
    if (!c) return null;
    const live = new Set(session.check!.rows.filter((r) => !r.row.excluded).map((r) => r.row.sourceTrackId));
    return { song: c.song.name, reach: moodReach(moods, exportLanes(c.tracks, c.groups).filter((l) => live.has(l.track.id))) };
  };
  const batch = ids ?? batchSongs(s).map((x) => x.id);
  for (const id of batch) {
    const one = reach(id);
    for (const r of one?.reach ?? []) { const b = entry(r.mood); b.lanes += r.lanes.length; b.songs.push(one!.song); }
  }
  // THIS SONG ONLY, when it is the only export that takes the song in view
  if (!ids && s.songId && !batch.includes(s.songId) && goesOut(all[s.songId])) {
    const one = reach(s.songId);
    for (const r of one?.reach ?? []) entry(r.mood).alone = { song: one!.song, lanes: r.lanes.length };
  }
  return [...by.values()];
}

/** The log line an export leaves when it bakes moods in — the check said it before; the log keeps it. */
function logBakedMoods(ids: readonly string[]): void {
  const baked = bakedMoods(useLightAct.getState(), useMoods.getState().moods, ids);
  if (baked.length) log('warn', 'keyframes', `LightAct · baked in: ${baked.map((b) => `the mood "${b.name}" at ${b.amount} (${b.lanes} lane${b.lanes === 1 ? '' : 's'})`).join(', ')} — the curves are what StruKture plays with the faders where they are`);
}

/** The layers of the chosen timeline, and the control with a given id among them (control ids are the project's, not a layer's). */
function timelineLayers(): TimelineLayer[] {
  const s = useLightAct.getState();
  return (s.catalog && s.preset ? findTimeline(s.catalog, s.preset.destination)?.layers : null) ?? [];
}
function controlOf(variableId: number) {
  for (const tl of timelineLayers()) { const v = tl.layer.variables.find((x) => x.id === variableId); if (v) return { tl, v }; }
  return null;
}

function savePreset(preset: LightActExportPreset): void {
  const c = songContext();
  if (!c) return;
  const d = songDataFor(c.id);
  // the song keeps the bindings of every timeline of the project: the chosen one's rows and the parked ones — and
  // which layers the chosen timeline has, which tells the two apart where the project is not read — with the id of
  // the timeline and the project file they were read from, so ids an older build keeps beside a destination it moved,
  // or beside another .la it carried the preset to, say nothing [0.25.0]
  const { destLayerIds: _carried, destLayerIdsFor: _carriedFor, destLayerIdsProject: _carriedFrom, ...rest } = preset;
  const layers = destLayersOf(preset, (d.lightactPresets ?? []).find((p) => p.id === preset.id));
  const next: LightActExportPreset = { ...rest, ...(layers ? { destLayerIds: layers, destLayerIdsFor: preset.destination.timelineId, destLayerIdsProject: preset.projectPath } : {}), rows: [...useLightAct.getState().parked, ...preset.rows], updatedAt: new Date().toISOString() };
  d.lightactPresets = [...(d.lightactPresets ?? []).filter((p) => p.id !== next.id), next];
  // BACKUP [0.43.0] G7: the .la set here is this computer's own for that song and preset, LIVE or not — a MAIN that comes
  // back STANDBY after a crash keeps it when the LIVE computer's .la is not on it
  noteOwnLightactPath(c.id, next.id, next.projectPath, useSettings.getState().set);
  markProjectDirty('song');
}

/**
 * A song whose bindings are for the project `from` has them for `to` too, a new project made from it whose timelines have the
 * same ids: the LightAct row goes by them. The same as reading `to` in the panel does, also with no project read there.
 */
export function carryBindings(from: string, to: string): void {
  let some = false;
  for (const song of useApp.getState().songs) {
    const d = songDataFor(song.id), had = (d.lightactPresets ?? []).filter((p) => samePath(p.projectPath, from)).at(-1);
    if (!had || d.lightactPresets!.some((p) => samePath(p.projectPath, to))) continue;
    const next: LightActExportPreset = { ...structuredClone(had), id: newParamId('lp'), projectPath: to, updatedAt: new Date().toISOString() };
    d.lightactPresets = [...d.lightactPresets!, next];
    noteOwnLightactPath(song.id, next.id, to, useSettings.getState().set);
    some = true;
  }
  if (some) markProjectDirty('song');
}

/** The panel writes a project now (EXPORT, CREATE TIMELINES, TIMECODE & ORDER have a job each; this is the first of them). */
export const exportRuns = (s = useLightAct.getState()): boolean => !!s.job && ['evaluating', 'validating', 'backing_up', 'writing_copy'].includes(s.job.state);

/** Every song forgets its bindings for one project file: the copy SEND TO OPEN LIGHTACT worked on, which is gone again. */
export function forgetProject(path: string): void {
  let some = false;
  for (const song of useApp.getState().songs) {
    const d = songDataFor(song.id), kept = (d.lightactPresets ?? []).filter((p) => !samePath(p.projectPath, path));
    if (kept.length === (d.lightactPresets ?? []).length) continue;
    d.lightactPresets = kept;
    some = true;
  }
  if (some) markProjectDirty('song');
}

/**
 * The destination timeline's layers for a save [0.25.0], read by the export preview's ESTIMATE (lightactPreview) to
 * leave out the rows parked on the project's other timelines. From the catalog the preset is saved against: its
 * timeline's layer ids, or none when the timeline is not in it. With no catalog of its project (the panel lets its
 * catalog go each time it opens, until the read comes back), what the same preset recorded for the same timeline
 * stays — a destination is only ever changed against a catalog by this build. The recorded ids are that timeline's
 * only when they were read from it (`destLayerIdsFor`) in this project file (`destLayerIdsProject`): a build before
 * 0.25.0 moves the destination, or carries the preset to another .la, and keeps them beside it, and they are not
 * carried over as the new timeline's. A preset saved before 0.25.0 has none, and nothing adds them on load: its
 * ESTIMATE counts every row until the project is read and it is saved again.
 */
function destLayersOf(preset: LightActExportPreset, before: LightActExportPreset | undefined): number[] | undefined {
  const catalog = useLightAct.getState().catalog;
  if (catalog && samePath(catalog.project_path || preset.projectPath, preset.projectPath)) return findTimeline(catalog, preset.destination)?.layers.map((l) => l.layer.id);
  const same = before?.destLayerIds && before.destLayerIdsFor === preset.destination.timelineId && before.destination.groupId === preset.destination.groupId && before.destination.timelineId === preset.destination.timelineId
    && !!before.destLayerIdsProject && samePath(before.destLayerIdsProject, preset.projectPath);
  return same ? [...before!.destLayerIds!] : undefined;
}

function patchPreset(patch: Partial<LightActExportPreset>): void {
  const p = useLightAct.getState().preset;
  if (!p) return;
  const next = { ...p, ...patch };
  set({ preset: next, result: null, job: null });
  savePreset(next);
  recheck();
}

/** goes up with every project that is asked for (readProject) */
let askedFor = 0;

export function openLightActExport(): void {
  const songId = E.songId, before = askedFor;
  const last = [...((songId ? songDataFor(songId) : null)?.lightactPresets ?? [])].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).pop() ?? null;
  set({ exportOpen: true, error: '', result: null, job: null, batch: null, songId, sessions: {}, preset: last ? prunePreset(last, songContext(songId)?.tracks ?? []) : null, catalog: null, reports: {}, hints: [], healed: [], carried: null, parked: [], check: null });
  // the song's last project, unless one was asked for since (a model that opened the panel for it): that one stays [0.72.2]
  void runner.available().then((helper) => { set({ helper }); if (helper.ok && last && askedFor === before) void readProject(last.projectPath); });
}
export function closeLightActExport(): void { abort?.abort(); set({ exportOpen: false }); }

/**
 * The operations that read the project or change the song in view take turns: each awaits the helper, and one that
 * started for a song must not finish into another song's bindings (the background pass over the songs of the set
 * list and a click in the panel would otherwise interleave).
 */
let turn: Promise<void> = Promise.resolve();
function inTurn(fn: () => Promise<void>): Promise<void> {
  const next = turn.then(fn, fn);
  turn = next.catch(() => undefined);
  return next;
}

/** Read a saved .la: its targets by id. Offline — what LightAct has not saved yet is not in it. */
export function readProject(path?: string): Promise<void> { askedFor++; return inTurn(() => readProjectNow(path)); }
async function readProjectNow(path?: string): Promise<void> {
  const project = path || await pick('Saved LightAct project', '*.la', useLightAct.getState().preset?.projectPath || usePrefs.getState().home);
  if (!project) return;
  const was = useLightAct.getState().catalog;
  // the song in view is the active one until the panel picks another
  set({ busy: 'inspecting', error: '', result: null, job: null, songId: viewSongId() });
  try {
    // the file as it is BEFORE the read: saved again while it is read, the next look sees it changed and reads it again
    const stamp = await stampOf(project);
    const catalog = await runner.run<LaCatalog>({ command: 'catalog', project });
    onDisk = stamp ? { path: project, ...stamp } : null;
    // the same show read again — that file, or a copy of it: its timelines keep their ids, so a rename in LightAct shows
    if (was && sameShow(was.project_path ?? '', catalog.project_path ?? project)) sayRenames(was, catalog, project);
    const { preset, carried } = loadPreset(songContext(), catalog, project);
    set({ catalog, preset, carried, sessions: {}, parked: [], reports: {}, hints: [], healed: [], busy: '', saved: null });
    if (preset && findTimeline(catalog, preset.destination)) await chooseDestinationNow(preset.destination); else recheck();
    await prepareAllNow();
    sayAddressMismatches();
  } catch (e) {
    set({ busy: '', error: (e as Error).message, catalog: null });
  }
}

/**
 * The song's saved bindings for this project — or the ones it was working in, carried over to it (`carryPreset`:
 * an export always writes a NEW file, and a project saved again under another name is a new file too) — or fresh
 * ones, aimed at the timeline that carries the song's name.
 */
function loadPreset(c: SongContext | null, catalog: LaCatalog, project: string): { preset: LightActExportPreset | null; carried: CarryNote | null } {
  if (!c) return { preset: null, carried: null };
  const saved = songDataFor(c.id).lightactPresets ?? [];
  const known = saved.find((x) => samePath(x.projectPath, project));
  const carry = known ? null : carryPreset(saved, catalog.project_path || project, newParamId('lp'));
  const loaded = prunePreset(known ?? carry?.preset ?? newPreset(project, newParamId('lp')), c.tracks);
  // rows from before 0.19.2 carry no layer: they were bound on the preset's destination layer. The project path is
  // kept in ONE spelling - the catalog's: the file dialog gives backslashes, the helper forward slashes, and a preset
  // saved under one met a fresh one under the other in the same export ("must go into one LightAct project", 0.22.1)
  let preset = { ...loaded, projectPath: catalog.project_path || project, rows: loaded.rows.map((r) => (r.layerId ? r : { ...r, layerId: loaded.destination.layerId })) };
  if (!findTimeline(catalog, preset.destination)) { const hit = matchTimeline(catalog, c.song.name); if (hit) preset = { ...preset, destination: { groupId: hit.groupId, timelineId: hit.timelineId, trackId: 0, layerId: 0 } }; }
  if (carry && loaded.rows.length) log('info', 'keyframes', `LightAct · ${c.song.name}: ${loaded.rows.length} binding${loaded.rows.length === 1 ? '' : 's'} carried over from ${carry.from.projectPath} — this song had none for ${preset.projectPath}; each one is re-pointed at the control of its name and checked`);
  return { preset, carried: carry && loaded.rows.length ? { from: carry.from.projectPath, rows: loaded.rows.length } : null };
}

// ---------- the project saved again in LightAct [0.25.1] ----------

/**
 * The project the catalog was read from, as it was on disk just before that read (its size and time): LightAct saving
 * it again shows as another size or time [0.25.2: Cole renamed a timeline in LightAct and the panel went on showing the
 * old name — it had read the project the last export came FROM, while LightAct had the export's copy open].
 */
let onDisk: { path: string; size: number; mtimeMs: number } | null = null;
let checking = false;

/** Two paths of one show: the same folder and the same name once the exports' `__curves_<job>` tails are dropped. */
export function sameShow(a: string, b: string): boolean {
  const x = projectLineage(a), y = projectLineage(b);
  return x.folder === y.folder && x.stem === y.stem;
}

async function stampOf(path: string): Promise<{ size: number; mtimeMs: number } | null> {
  try {
    const st = await fs().stat(path);
    return st.exists && st.isFile ? { size: st.size, mtimeMs: st.mtimeMs } : null;
  } catch { return null; }
}

/**
 * One look at the show on disk while the LIGHTACT panel is open: 'same' (nothing newer than what was read), 'saved' (the
 * file read was saved again in LightAct), 'copy' (a newer copy of the same show sits beside it — the copy an export
 * wrote, opened and saved in LightAct; the newest wins), or 'none' (the panel closed, no project read). What it finds
 * goes to `saved` — the panel says it with one button to read it (a read walks every song: it is never started
 * unasked, under an export, a file dialog or a result on screen) — and to the LOG once.
 */
export async function checkLightActProject(): Promise<'none' | 'same' | 'saved' | 'copy'> {
  const s = useLightAct.getState();
  // SEND TO OPEN LIGHTACT and MATCH TIMECODE write copies of the show themselves, and read the last one when they are done
  if (checking || !s.exportOpen || !s.catalog || !onDisk || s.send.step || projectInHand()) return 'none';
  checking = true;
  try {
    const read = onDisk;
    let found: { path: string; mtimeMs: number; copy: boolean } | null = null;
    const now = await stampOf(read.path);
    if (now && (now.size !== read.size || now.mtimeMs !== read.mtimeMs)) found = { path: read.path, mtimeMs: now.mtimeMs, copy: false };
    let entries: Awaited<ReturnType<ReturnType<typeof fs>['list']>> = [];
    try { entries = await fs().list(dirname(read.path)); } catch { entries = []; }
    for (const e of entries) {
      if (e.isDir || !/\.la$/i.test(e.name) || samePath(e.path, read.path) || !sameShow(e.path, read.path)) continue;
      if (!(e.mtimeMs > read.mtimeMs) || (found && e.mtimeMs <= found.mtimeMs)) continue;
      found = { path: e.path, mtimeMs: e.mtimeMs, copy: true };
    }
    // a read while this looked: it is about that one now
    if (onDisk !== read || !useLightAct.getState().exportOpen || projectInHand()) return 'none';
    const was = useLightAct.getState().saved;
    if (!found) { if (was) set({ saved: null }); return 'same'; }
    if (!was || !samePath(was.path, found.path) || was.mtimeMs !== found.mtimeMs) {
      const name = basename(found.path);
      const when = new Date(found.mtimeMs).toLocaleString();
      set({ saved: { ...found, name } });
      if (!was || !samePath(was.path, found.path)) {
        log('info', 'keyframes', found.copy
          ? `LightAct · a newer copy of this show was saved: ${name} (${when}) — the LIGHTACT panel reads ${basename(read.path)}; READ IT there to follow it`
          : `LightAct · ${name} was saved again in LightAct (${when}) — ↻ REFRESH in the LIGHTACT panel reads what changed`);
      }
    }
    return found.copy ? 'copy' : 'saved';
  } finally { checking = false; }
}

/** Look at the project every `ms` while the panel is open (the panel calls this); returns the stop. */
export function watchLightActProject(ms = 2000): () => void {
  const timer = setInterval(() => { void checkLightActProject(); }, ms);
  return () => clearInterval(timer);
}

/**
 * The timelines LightAct renamed between two reads of one project (by id), said in the LOG — one line per rename, naming
 * the songs it concerns [0.26.0]: the songs whose bindings for this project aim at the renamed timeline, with how many
 * (they are intact — ids do not change on a rename — and nothing re-aims them: only a destination that is GONE is re-aimed,
 * in loadPreset), and the songs whose name the timeline now carries and did not before. "This project" is the file just
 * read or the one read before it: a copy saved in LightAct carries the bindings of the file the export came from.
 */
function sayRenames(was: LaCatalog, now: LaCatalog, project: string): void {
  const before = new Map<number, string>();
  for (const g of was.groups) for (const t of g.timelines) before.set(t.id, t.name);
  const songs = useApp.getState().songs;
  const wasPath = was.project_path ?? '', nowPath = now.project_path || project;
  const presetOf = (id: string) => { const saved = songDataFor(id).lightactPresets ?? []; return saved.find((p) => samePath(p.projectPath, nowPath)) ?? (wasPath ? saved.find((p) => samePath(p.projectPath, wasPath)) : undefined); };
  for (const g of now.groups) for (const t of g.timelines) {
    const old = before.get(t.id);
    if (old === undefined || old === t.name) continue;
    const layers = new Set(findTimeline(now, { groupId: g.id, timelineId: t.id })?.layers.map((l) => l.layer.id) ?? []);
    const bound = songs.flatMap((s) => { const p = presetOf(s.id); return p && p.destination.groupId === g.id && p.destination.timelineId === t.id ? [{ name: s.name, n: p.rows.filter((r) => layers.has(rowLayerId(r, p))).length }] : []; });
    log('info', 'keyframes', `LightAct · renamed in LightAct: timeline "${old}" is now "${t.name}"${bound.length ? ` — bound to it: ${bound.map((b) => `${b.name} (${b.n} binding${b.n === 1 ? '' : 's'})`).join(', ')}` : ''}`);
    for (const s of songs) {
      if (matchTimeline(now, s.name)?.timelineId !== t.id || matchTimeline(was, s.name)?.timelineId === t.id) continue;
      const p = presetOf(s.id);
      if (p?.destination.timelineId === t.id) continue;                                     // named above, as bound
      const aimed = p ? now.groups.find((x) => x.id === p.destination.groupId)?.timelines.find((x) => x.id === p.destination.timelineId) : undefined;
      log('info', 'keyframes', `LightAct · "${t.name}" now carries the name of song ${s.name} — ${aimed ? `its bindings aim at "${aimed.name}"` : 'it has no binding for this project; pick it on the right'}`);
    }
  }
}

/** One match by name, or none — the rule lives with CREATE TIMELINES (lightactTimelines.ts), which names new timelines by it. */
export { matchTimeline };

/**
 * Group › Timeline, by ids: the export works on the whole timeline — every layer of every track — so a lane goes
 * to a control of whichever layer has it. Reads the node graph of each layer (one helper call), lets rows follow
 * their controls, and binds what the identities prove.
 */
export function chooseDestination(destination: LaDestination): Promise<void> { return inTurn(() => chooseDestinationNow(destination)); }
async function chooseDestinationNow(destination: LaDestination): Promise<void> {
  const s = useLightAct.getState();
  if (!s.catalog || !s.preset) return;
  const timeline = findTimeline(s.catalog, destination);
  const layerIds = new Set(timeline?.layers.map((l) => l.layer.id) ?? []);
  const anywhere = new Set(s.catalog.groups.flatMap((g) => g.timelines.flatMap((t) => t.tracks.flatMap((k) => k.layers.map((l) => l.id)))));
  // this timeline's rows are worked on; the other timelines' rows wait untouched (looking elsewhere never costs a
  // binding); a row whose layer is nowhere any more (a rebuilt layer has a new id) looks for its control below
  const every = [...s.parked, ...s.preset.rows];
  const orphans = timeline ? every.filter((r) => !anywhere.has(r.layerId ?? 0)) : [];
  const preset = { ...s.preset, destination, breadcrumb: timeline?.breadcrumb ?? '', rows: every.filter((r) => layerIds.has(r.layerId ?? 0)) };
  set({ preset, parked: every.filter((r) => !layerIds.has(r.layerId ?? 0) && !orphans.includes(r)), reports: {}, hints: [], healed: [], busy: timeline ? 'binding' : '', error: '' });
  if (!timeline) { recheck(); return; }
  const reports: Record<number, LaBindingReport | null> = {};
  try {
    const out = await runner.run<{ reports: LaBindingReport[] }>({ command: 'bindings', project: preset.projectPath, layer_ids: timeline.layers.map((l) => l.layer.id) });
    for (const r of out.reports) reports[r.layer_id] = r;
    // a Notch block's whole numbers arrive rangeless: the block's own range opens them as choices (applyBlockRanges)
    const cat = useLightAct.getState().catalog;
    if (cat && applyBlockRanges(cat, out.reports)) set({ catalog: { ...cat } });
  } catch (e) { set({ error: `The node graphs of this timeline could not be read: ${(e as Error).message}` }); }
  // rows follow their controls first (a reloaded block gives every Notch control a new id), then the lanes that
  // are still free bind by identity — a stale row never sits red beside a control it could have followed
  const lanes = exportLanes(songContext()?.tracks ?? [], songContext()?.groups ?? []);
  let rows: LaBindingRow[] = [];
  const notes: HealNote[] = [];
  for (const tl of timeline.layers) {
    const healed = healRows(lanes, tl.layer, reports[tl.layer.id] ?? null, preset.rows.filter((r) => r.layerId === tl.layer.id));
    rows.push(...healed.rows);
    notes.push(...healed.notes);
  }
  for (const row of orphans) {
    // a row of a layer that is gone goes to the ONE layer of this timeline that can place it; two candidates are a guess
    const placed = timeline.layers.map((tl) => ({ tl, out: healRows(lanes, tl.layer, reports[tl.layer.id] ?? null, [{ ...row, layerId: tl.layer.id }]).rows.filter((r) => !rows.some((x) => x.variableId === r.variableId)) })).filter((c) => c.out.length === 1);
    const lane = lanes.find((l) => l.track.id === row.sourceTrackId)?.label ?? row.sourceTrackId;
    if (placed.length === 1) { rows.push(placed[0].out[0]); notes.push({ trackId: row.sourceTrackId, lane, was: row.variableName, how: 'name', now: `${placed[0].tl.label} › ${placed[0].out[0].variableName}` }); }
    else notes.push({ trackId: row.sourceTrackId, lane, was: `${row.variableName} (its layer is gone)`, how: 'dropped' });
  }
  const order = new Map(every.map((r, i) => [r.id, i]));
  rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
  const hints: BindingHint[] = [];
  let bound = 0;
  for (const tl of timeline.layers) {
    const auto = autoBindRows(lanes, tl.layer, reports[tl.layer.id] ?? null, rows, () => newParamId('row'));
    rows = [...rows, ...auto.rows.map((r) => ({ ...r, layerId: tl.layer.id }))];
    bound += auto.rows.length;
    hints.push(...auto.hints.map((h) => ({ ...h, why: timeline.layers.length > 1 ? `${tl.label} · ${h.why}` : h.why })));
  }
  // a name that several layers have (every clip has an Opacity) suggests nothing
  let once = hints.filter((h) => hints.filter((x) => x.sourceTrackId === h.sourceTrackId).length === 1 && !rows.some((r) => r.sourceTrackId === h.sourceTrackId));
  // AUTO-LINK: a lane named exactly like ONE control that is wired straight into a Play Notch input is that Notch
  // parameter's lane — bound without asking (the row still says what it proves). Any other same-name stays a suggestion.
  const wired = (id: number) => Object.values(reports).some((r) => r?.variables.some((b) => b.variable_id === id && b.status === 'direct' && b.targets.length > 0));
  const linked = once.filter((h) => wired(h.variable.id) && !rows.some((r) => r.variableId === h.variable.id) && !preset.excludedTrackIds.includes(h.sourceTrackId));
  for (const h of linked) {
    const tl = timeline.layers.find((l) => l.layer.variables.some((v) => v.id === h.variable.id))!;
    rows.push({ id: newParamId('row'), sourceTrackId: h.sourceTrackId, variableId: h.variable.id, curveId: h.variable.curves[0].id, variableName: h.variable.name, variableGroup: h.variable.variable_group_name || undefined, layerId: tl.layer.id });
  }
  once = once.filter((h) => !linked.includes(h));
  if (linked.length) log('info', 'keyframes', `LightAct · ${linked.length} lane${linked.length === 1 ? '' : 's'} linked to the Notch parameter of the same name (${linked.slice(0, 4).map((h) => h.variable.name).join(', ')}${linked.length > 4 ? ', …' : ''})`);
  const next = { ...preset, rows };
  // the carried note says what LANDED on this timeline, not what was brought: a row whose control is gone was dropped above
  const brought = new Set(every.map((r) => r.id));
  const kept = s.carried ? rows.filter((r) => brought.has(r.id)).length : 0;
  set({ reports, preset: next, hints: once, healed: notes, busy: '', carried: kept ? { ...s.carried!, rows: kept } : null });
  const followed = notes.filter((n) => n.how !== 'dropped');
  const dropped = notes.filter((n) => n.how === 'dropped');
  if (followed.length) log('info', 'keyframes', `LightAct · ${followed.length} binding${followed.length === 1 ? '' : 's'} followed ${followed.length === 1 ? 'its control' : 'their controls'} to new ids (${followed.slice(0, 4).map((n) => n.lane).join(', ')}${followed.length > 4 ? ', …' : ''}) — LightAct re-creates a layer's controls when its block is reloaded`);
  if (dropped.length) log('warn', 'keyframes', `LightAct · ${dropped.map((n) => `${n.lane} (was ${n.was})`).join(', ')}: the control is gone and none of that name was found — pick one in LIGHTACT BRIDGE`);
  if (bound) log('info', 'keyframes', `${bound} control${bound === 1 ? '' : 's'} bound by verified Notch identity (same block, composition and property id)`);
  savePreset(next);
  recheck();
}

/**
 * Route a lane to a control — any lane, any control the writer can take. `replaceRowId` re-points that row (the
 * control name on a row opens the picker); without it the control is added, except that rows of the lane that are
 * in error are replaced rather than kept red beside the new one. A control takes one lane, so picking one that
 * another lane holds MOVES it here, and says so. The control may be on any layer of the chosen timeline.
 */
export function bindRow(sourceTrackId: string, variableId: number, replaceRowId?: string): void {
  const s = useLightAct.getState();
  const hit = controlOf(variableId);
  const v = hit?.v;
  if (!s.preset || !hit || !v || !isBindable(v)) return;
  // a control that points at an object starts as a CHOICE between what it points at now and nothing else: the row's editor adds the rest
  const keep = replaceRowId ? s.preset.rows.find((r) => r.id === replaceRowId && r.variableId === v.id)?.choices : undefined;
  const now = v.reference?.options.find((o) => o.id === v.reference!.current) ?? v.reference?.options[0];
  const choices = v.reference ? keep ?? (now ? [{ id: now.id, name: now.name }] : []) : undefined;
  const row: LaBindingRow = { id: replaceRowId || newParamId('row'), sourceTrackId, variableId: v.id, curveId: v.curves[0].id, variableName: v.name, variableGroup: v.variable_group_name || undefined, layerId: hit.tl.layer.id, ...(choices ? { choices } : {}) };
  const broken = new Set((s.check?.rows ?? []).filter((r) => r.row.sourceTrackId === sourceTrackId && r.verdict === 'error' && !r.row.excluded).map((r) => r.row.id));
  const holder = s.preset.rows.find((r) => r.variableId === v.id && r.id !== replaceRowId && !(r.sourceTrackId === sourceTrackId && broken.has(r.id)));
  if (holder && holder.sourceTrackId === sourceTrackId) return;                       // this lane already goes there
  let rows = s.preset.rows.filter((r) => r !== holder && !broken.has(r.id));
  rows = replaceRowId && rows.some((r) => r.id === replaceRowId) ? rows.map((r) => (r.id === replaceRowId ? row : r)) : [...rows, row];
  if (holder) { const lanes = songContext()?.tracks ?? []; const from = lanes.find((t) => t.id === holder.sourceTrackId); log('info', 'keyframes', `LightAct · ${v.name} moved from ${from?.name || 'another lane'} to ${lanes.find((t) => t.id === sourceTrackId)?.name || 'this lane'} — a control takes one lane`); }
  set({ hints: s.hints.filter((h) => !(h.sourceTrackId === sourceTrackId && h.variable.id === variableId)), healed: s.healed.filter((n) => n.trackId !== sourceTrackId) });
  patchPreset({ rows, excludedTrackIds: s.preset.excludedTrackIds.filter((id) => id !== sourceTrackId) });
}
/** What a CHOICE row switches between, in band order (band 0 = the lane at its lowest). */
export function setRowChoices(rowId: string, choices: { id: number; name: string }[]): void {
  const p = useLightAct.getState().preset;
  if (p) patchPreset({ rows: p.rows.map((r) => (r.id === rowId ? { ...r, choices: choices.map((c) => ({ id: c.id, name: c.name })) } : r)) });
}

/** NOTCH ↔ VARIABLE on a row: withdraw (or restore) the lane's Notch claim for this binding. Visible in the row and in the report. */
export function setRowAsVariable(rowId: string, asVariable: boolean): void {
  const p = useLightAct.getState().preset;
  if (p) patchPreset({ rows: p.rows.map((r) => (r.id === rowId ? { ...r, asVariable: asVariable || undefined } : r)) });
}

/**
 * CREATE A LANE FROM A CONTROL: a new float lane named after an ordinary LightAct control — a video layer's
 * Opacity, a Volume, a custom variable — bound to it, starting from what the show plays there: the control's own keys
 * when LightAct plays a curve on it that changes [0.57.0], else the value the show has saved. No Notch block or
 * profile is involved. The lane's name is yours to change; the binding keeps the control's ids. One undo step.
 */
export function createLaneFromControl(variableId: number): Promise<string | null> {
  // in the panel's turn: a project read, a timeline chosen or a song selected never runs between the keys and the lane
  let made: string | null = null;
  return inTurn(async () => { made = await createLaneFromControlNow(variableId); }).then(() => made);
}
async function createLaneFromControlNow(variableId: number): Promise<string | null> {
  const s = useLightAct.getState();
  const v = controlOf(variableId)?.v;
  // a lane is made in the song that is open (its undo, its KEYFRAMES panel): the panel's selection has to be that song
  if (!s.preset || !v || !v.import_supported || !v.curves.length || !E.songId || !songContext()?.active) return null;
  const songId = E.songId;
  // the keys first: read while nothing is made, so the lane and its keys are one undo step
  const read = playsKeys(v) ? await readKeysFor(v, 'a lane made from it starts at the value the show has saved') : null;
  if (E.songId !== songId || !songContext()?.active || !useLightAct.getState().preset) { log('warn', 'keyframes', `no lane made from ${v.name}: the song changed while LightAct's keys were read`); return null; }
  const taken = new Set(E.kfTracks.map((t) => t.name.trim().toLowerCase()));
  const base = v.name.trim() || `control ${v.id}`;
  const label = [base, `${v.variable_group_name} ${base}`.trim(), `${base} ${v.id}`].find((n) => !taken.has(n.toLowerCase())) ?? `${base} ${v.id}`;
  const value = read?.keys[0]?.[1] ?? laneValueOf(v);
  const out = createParameters([{ label, kind: 'float', components: [{ label: '', constantValue: value }] }]);
  const lane = out.created[0]?.components[0]?.scalarTrackId;
  if (!lane) { log('warn', 'keyframes', `no lane made for ${base}: ${out.skipped.join(' · ')}`); return null; }
  const tr = read?.keys.length ? E.kfTracks.find((t) => t.id === lane) : undefined;
  // inside the step createParameters took: undo takes the lane away, keys and all
  if (tr && read) { tr.keys = read.keys.map((k) => [...k] as typeof k); bumpKeyframes(); markDirty(); }
  bindRow(lane, v.id);
  const what = `${v.variable_group_name ? `${v.variable_group_name} › ` : ''}${v.name} (id ${v.id})`;
  log('info', 'keyframes', tr && read
    ? `lane "${label}" made from the LightAct control ${what} with the keys LightAct plays on it · ${lightActKeysText(read)}`
    : `lane "${label}" made from the LightAct control ${what} · constant ${value.toFixed(3)} until it is keyed`);
  return lane;
}

// ---------- KEYS FROM LIGHTACT [0.57.0] ----------

// ---------- CREATE LANES [0.59.2] ----------

/** A control of the song's timeline as LIGHTACT BRIDGE › CREATE LANES lists it — the way UNREAL and DISGUISE list theirs. */
export interface LightActParam {
  /** the control — for a colour, a position or a size the whole of it, under its own id [0.71.0] */
  v: LaVariable;
  /** what a lane is bound to: the control itself, or each value of a colour (R G B, A where it has one), a position, a size — and the lane that drives it */
  parts: { v: LaVariable; lane: string | null }[];
  tl: TimelineLayer;
  /** the lane CREATE LANES makes: "Layer › Control" — "Layer › Group › Control" when the layer has two of that name */
  name: string;
  /** the lane that drives it now: a control takes one lane (a colour, one for each of its values: null while one is free) */
  lane: string | null;
  /** why no lane can be made from it, in LightAct's words ('' = one can) */
  why: string;
  /** the keys LightAct plays on it, which its lane takes (0: LightAct plays none — the lane starts at the saved value) */
  keys: number;
  /** a CHOICE [0.59.3]: what the param picks between — a Mapping's mapping objects, a Blend mode's modes — in LightAct's order */
  choice: LaReferenceOption[] | null;
}

/** The band of a CHOICE lane that picks option `index` of `count`: its middle, so a nudge either way stays on it. */
export function choiceValue(index: number, count: number): number {
  return count > 0 ? (Math.max(0, Math.min(count - 1, index)) + 0.5) / count : 0;
}

/** Every control of every layer of the song's timeline, in LightAct's order: track, layer, control. */
export function lightActParams(): LightActParam[] {
  const rows = useLightAct.getState().preset?.rows ?? [];
  const lanes = songContext()?.tracks ?? [];
  const out: LightActParam[] = [];
  for (const tl of timelineLayers()) {
    const layer = tl.layer.name.trim() || tl.label;
    // a colour's values come one after the other, each a control of its own: listed as the one control they are [0.71.0]
    const listed: { v: LaVariable; parts: LaVariable[] }[] = [];
    for (const v of tl.layer.variables) {
      const of = v.component_of;
      const last = listed[listed.length - 1];
      if (of && last?.parts[0].component_of?.variable_id === of.variable_id) last.parts.push(v);
      else listed.push({ v: of ? { ...v, id: of.variable_id, name: of.name, curves: [] } : v, parts: [v] });
    }
    const named = new Map<string, number>();
    for (const { v } of listed) { const k = v.name.trim().toLowerCase(); named.set(k, (named.get(k) ?? 0) + 1); }
    for (const { v, parts: values } of listed) {
      const base = v.name.trim() || `control ${v.id}`;
      const twice = (named.get(v.name.trim().toLowerCase()) ?? 0) > 1 && v.variable_group_name.trim();
      const parts = values.map((x) => {
        const held = rows.find((r) => r.variableId === x.id && !r.excluded);
        return { v: x, lane: held ? (lanes.find((t) => t.id === held.sourceTrackId)?.name || 'a lane') : null };
      });
      // a Mapping, a Blend mode, a Direction: a CHOICE lane, its 0…1 cut into one band per option [0.59.3]
      const choice = v.reference && v.reference.options.length ? v.reference.options : null;
      const why = v.reference && !choice ? 'LightAct lists nothing it can point at'
        : !v.reference && !v.import_supported ? (v.unsupported_reason || 'the export cannot write this control')
        : values.some((x) => x.curves.length !== 1) ? 'it is not one curve' : '';
      out.push({
        v, parts, tl, why, choice,
        name: twice ? `${layer} › ${v.variable_group_name.trim()} › ${base}` : `${layer} › ${base}`,
        lane: parts.every((x) => x.lane) ? parts.map((x) => x.lane).join(', ') : null,
        keys: choice ? 0 : Math.max(0, ...values.map((x) => (playsKeys(x) ? x.lightact_keys!.keys : 0))),
      });
    }
  }
  return out;
}

/** Each value of a colour, a position or a size as a param of its own — "Looks › Colour R" [0.71.0]; none for a control that is one value. */
export function lightActValues(p: LightActParam): LightActParam[] {
  if (!p.v.component_of) return [];
  return p.parts.map((x) => ({ ...p, v: x.v, parts: [x], name: `${p.name} ${x.v.component_of!.label}`, lane: x.lane, keys: playsKeys(x.v) ? x.v.lightact_keys!.keys : 0 }));
}

/** The parameter a param's lanes make together, or null when each is a lane of its own: a colour is a color with its strip on. */
function parameterOf(p: LightActParam): Pick<NewParameter, 'kind' | 'linkKeyEdits' | 'colorStrip' | 'colorSemantics'> | null {
  const of = p.v.component_of;
  if (!of || p.parts.length !== of.count || p.parts.some((x) => x.lane)) return null;
  // (as + COLOR makes one; three values are a color without alpha, which KEYFRAMES keeps as a vec3 with the strip)
  if (of.kind === 'color') return of.count === 4 ? { kind: 'color', linkKeyEdits: true, colorStrip: true, colorSemantics: { space: 'sRGB', alpha: 'straight' } } : { kind: 'vec3', linkKeyEdits: true, colorStrip: true };
  return { kind: of.count === 2 ? 'vec2' : of.count === 3 ? 'vec3' : 'vec4' };
}

/**
 * CREATE LANES: a KEYFRAMES lane of the song that is open for each control ticked — named "Layer › Control", bound to
 * it (so EXPORT writes it back there), starting from what the show plays: LightAct's own keys where it plays a curve
 * that changes, else the value the show has saved. ONE undo step and one LOG line for all of them; the project is only
 * read. A control that cannot take a curve, or that a lane drives already, is left out and said. Returns how many
 * lanes were made.
 */
export function createLightActLanes(variableIds: readonly number[]): Promise<number> {
  let made = 0;
  return inTurn(async () => { made = await createLightActLanesNow(variableIds); }).then(() => made);
}
async function createLightActLanesNow(variableIds: readonly number[]): Promise<number> {
  const s = useLightAct.getState();
  const c = songContext();
  if (!s.preset || !s.catalog?.project_path || !c?.active || !E.songId) return 0;
  const where = findTimeline(s.catalog, s.preset.destination)?.breadcrumb ?? 'the timeline';
  const params = lightActParams();
  const left: string[] = [];
  const todo: LightActParam[] = [];
  for (const id of new Set(variableIds)) {
    const p = params.find((x) => x.v.id === id) ?? params.flatMap(lightActValues).find((x) => x.v.id === id);
    if (!p) left.push(`control ${id} (not on ${where} — REFRESH)`);
    else if (p.why) left.push(`${p.name} (${p.why})`);
    else if (p.lane) left.push(`${p.name} (${p.lane} drives it already)`);
    // a colour with a lane on one of its values already: the others get a lane each
    else todo.push(...(parameterOf(p) || p.parts.length === 1 ? [p] : lightActValues(p).filter((x) => !x.lane)));
  }
  if (!todo.length) { log('info', 'keyframes', `CREATE LANES: no lane made — ${left.join(' · ') || 'nothing ticked'}`); return 0; }
  // the keys first, for the controls LightAct plays a curve on: read while nothing is made, so lanes and keys are one step
  const reads = new Map<number, LaneFromLightAct>();
  const notes: string[] = [];
  const keyed = todo.flatMap((p) => (p.choice ? [] : p.parts.filter((x) => playsKeys(x.v)).map((x) => ({ v: x.v, name: p.parts.length > 1 ? `${p.name} ${x.v.component_of!.label}` : p.name }))));
  if (keyed.length && !c.timing) notes.push(`${keyed.map((p) => p.name).join(', ')}: LightAct's keys not read — ${c.song.name}'s beats are not known yet (open the song once), so ${keyed.length === 1 ? 'it starts' : 'they start'} at the saved value`);
  else if (keyed.length && c.timing) {
    const songId = E.songId;
    set({ busy: 'reading keys', error: '' });
    const controls: LaControlKeys[] = [];
    try {
      for (let i = 0; i < keyed.length; i += 256) {
        const r = await runner.run<{ controls: LaControlKeys[] }>({ command: 'curve-keys', project: s.catalog.project_path, variable_ids: keyed.slice(i, i + 256).map((p) => p.v.id), expected_sha256: s.catalog.project_sha256 });
        controls.push(...(r.controls ?? []));
      }
    } catch (e) {
      const why = (e as Error).message;
      log('warn', 'keyframes', `CREATE LANES: the keys LightAct plays were not read — ${why} — no lane made`);
      set({ error: why });
      return 0;
    } finally {
      if (useLightAct.getState().busy === 'reading keys') set({ busy: '' });
    }
    if (E.songId !== songId || !songContext()?.active || !useLightAct.getState().preset) { log('warn', 'keyframes', 'CREATE LANES: the song changed while LightAct\'s keys were read — no lane made'); return 0; }
    for (const p of keyed) {
      const control = controls.find((x) => x.variable_id === p.v.id);
      const why = !control ? 'not read' : !control.plays ? 'LightAct no longer plays its curve' : control.layer_start_seconds !== 0 ? 'its layer does not start at the timeline\'s start' : '';
      const read = control && !why ? laneKeysFromLightAct(control, c.timing, c.duration) : null;
      if (read?.keys.length) reads.set(p.v.id, read);
      else notes.push(`${p.name} starts at the saved value (${why || 'no keys inside the song'})`);
    }
  }
  // a name a lane of the song has already takes the control's id
  const taken = new Set(E.kfTracks.map((t) => t.name.trim().toLowerCase()));
  const laneNames = (p: LightActParam, label: string) => (p.parts.length > 1 ? p.parts.map((x) => `${label} ${x.v.component_of!.label}`) : [label]).map((n) => n.toLowerCase());
  const labels = todo.map((p) => {
    const label = [p.name, `${p.name} ${p.v.id}`].find((n) => !laneNames(p, n).some((x) => taken.has(x))) ?? `${p.name} ${p.v.id}`;
    for (const n of laneNames(p, label)) taken.add(n);
    return label;
  });
  // a CHOICE lane starts in the middle of the band of what the param points at now
  const start = (p: LightActParam, v: LaVariable) => (p.choice ? choiceValue(p.choice.findIndex((o) => o.id === v.reference!.current), p.choice.length) : reads.get(v.id)?.keys[0]?.[1] ?? laneValueOf(v));
  const out = createParameters(todo.map((p, i) => ({ label: labels[i], ...(parameterOf(p) ?? { kind: 'float' as const }), components: p.parts.map((x) => ({ label: p.parts.length > 1 ? x.v.component_of!.label : '', constantValue: start(p, x.v), ...(x.v.range ? { authoredRange: [x.v.range.min, x.v.range.max] as [number, number] } : {}) })) })));
  // inside the one step createParameters took: each lane takes its keys, then its binding
  const made: string[] = [];
  for (const g of out.created) {
    const i = labels.indexOf(g.label);
    if (i < 0) continue;
    const p = todo[i];
    p.parts.forEach(({ v }, k) => {
      const tr = E.kfTracks.find((t) => t.id === g.components[k]?.scalarTrackId);
      if (!tr) return;
      const read = reads.get(v.id);
      if (read) tr.keys = read.keys.map((x) => [...x] as typeof x);
      bindRow(tr.id, v.id);
      if (p.choice) {
        // every option LightAct lists, in its order: BINDINGS' choice editor narrows them
        const row = useLightAct.getState().preset?.rows.find((r) => r.sourceTrackId === tr.id && r.variableId === v.id);
        if (row) setRowChoices(row.id, p.choice.map((o) => ({ id: o.id, name: o.name })));
        const now = p.choice.find((o) => o.id === v.reference!.current);
        made.push(`"${tr.name}" a choice of ${p.choice.length}${now ? `, on ${optionLabel(v, now)}` : ''}`);
      } else made.push(read ? `"${tr.name}" ${tr.keys.length} key${tr.keys.length === 1 ? '' : 's'}` : `"${tr.name}" at ${v.range ? `${valueText(v)} (${rangeText(v)})` : g.components[k].constantValue.toFixed(2)}`);
    });
  }
  bumpKeyframes(); markDirty();
  if (out.skipped.length) left.push(...out.skipped);
  log(made.length ? 'info' : 'warn', 'keyframes', `CREATE LANES: ${made.length} lane${made.length === 1 ? '' : 's'} made from ${where}${made.length ? `, each bound to its control: ${made.join(', ')}` : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}${left.length ? ` · left out: ${left.join(' · ')}` : ''}${made.length ? ' · one undo step' : ''}`);
  return made.length;
}

/**
 * The control's keys as a lane of the song that is open, or null (said in the LOG: `otherwise` is what happens instead).
 * Only what the export can write back: a float control it takes, on a layer that starts at the timeline's 0 — a later
 * layer's keys would land early on the song, and its curve is not exported either.
 */
async function readKeysFor(v: LaVariable, otherwise: string): Promise<LaneFromLightAct | null> {
  const s = useLightAct.getState();
  const c = songContext();
  if (!s.catalog?.project_path || !c) return null;
  if (!v.import_supported) { log('warn', 'keyframes', `LightAct keys of ${v.name}: ${v.unsupported_reason || 'the export cannot write this control'} — ${otherwise}`); return null; }
  if (!c.timing) { log('warn', 'keyframes', `LightAct keys of ${v.name}: ${c.song.name}'s beats are not known yet (open the song once) — ${otherwise}`); return null; }
  set({ busy: 'reading keys', error: '' });
  try {
    const r = await runner.run<{ controls: LaControlKeys[] }>({ command: 'curve-keys', project: s.catalog.project_path, variable_ids: [v.id], expected_sha256: s.catalog.project_sha256 });
    const control = r.controls?.find((x) => x.variable_id === v.id);
    if (!control) throw new Error(`LightAct sent no keys for ${v.name}`);
    if (!control.plays) { log('warn', 'keyframes', `LightAct keys of ${v.name}: LightAct no longer plays its curve (saved again?) — ${otherwise}`); return null; }
    if (control.layer_start_seconds !== 0) { log('warn', 'keyframes', `LightAct keys of ${v.name}: its layer starts ${control.layer_start_seconds ?? '?'} s into the timeline, not at its start — keys there would not land where LightAct plays them (REFRESH if you moved it) — ${otherwise}`); return null; }
    return laneKeysFromLightAct(control, c.timing, c.duration);
  } catch (e) {
    const why = (e as Error).message;
    log('warn', 'keyframes', `LightAct keys of ${v.name} not read: ${why} — ${otherwise}`);
    set({ error: why });
    return null;
  } finally {
    if (useLightAct.getState().busy === 'reading keys') set({ busy: '' });
  }
}

/**
 * ⇣ KEYS FROM LIGHTACT on a binding row: the lane takes the keys LightAct plays on the row's control — every key it
 * had is replaced, in one undo step (Ctrl+Z puts them back). Only for the song that is open, a float control (not a
 * CHOICE) whose curve LightAct plays and that changes, and a lane that is not in a LOCKED group.
 */
export function keysFromLightAct(rowId: string): Promise<boolean> {
  let done = false;
  return inTurn(async () => { done = await keysFromLightActNow(rowId); }).then(() => done);
}
async function keysFromLightActNow(rowId: string): Promise<boolean> {
  const row = useLightAct.getState().preset?.rows.find((r) => r.id === rowId);
  const v = row ? controlOf(row.variableId)?.v : undefined;
  const c = songContext();
  if (!row || !v || row.choices?.length || !v.import_supported || !playsKeys(v) || !c?.active || !E.songId) return false;
  const lane = () => E.kfTracks.find((t) => t.id === row.sourceTrackId);
  const before = lane();
  if (!before || refuseLocked([before], 'keys from LightAct')) return false;
  const songId = E.songId;
  const read = await readKeysFor(v, 'the lane is left as it was');
  const tr = lane();
  if (!read || !read.keys.length) return false;
  if (E.songId !== songId || !tr) { log('warn', 'keyframes', `LightAct keys of ${v.name} not written: the song or the lane changed while they were read`); return false; }
  if (refuseLocked([tr], 'keys from LightAct')) return false;
  pushUndo();
  const had = tr.keys.length;
  tr.keys = read.keys.map((k) => [...k] as typeof k);
  bumpKeyframes(); markDirty();
  log('info', 'keyframes', `"${tr.name}" takes the keys LightAct plays on ${v.variable_group_name ? `${v.variable_group_name} › ` : ''}${v.name} (id ${v.id}) · ${lightActKeysText(read)} · the ${had} key${had === 1 ? '' : 's'} it had replaced (Ctrl+Z puts them back)`);
  return true;
}

export function unbindRow(rowId: string): void { const p = useLightAct.getState().preset; if (p) patchPreset({ rows: p.rows.filter((r) => r.id !== rowId) }); }

/**
 * START FRESH: the bindings carried over from the project this song was working in are not wanted — drop them and
 * bind this timeline from nothing. Only this timeline's rows go (the other timelines' are parked, as always), and
 * the preset they came from is left where it is: the song keeps one preset per project file.
 */
export function clearCarried(): void {
  const s = useLightAct.getState();
  if (!s.preset || !s.carried) return;
  log('info', 'keyframes', `LightAct · ${songContext()?.song.name ?? 'this song'}: the ${s.carried.rows} carried binding${s.carried.rows === 1 ? '' : 's'} dropped — ${s.preset.projectPath} is bound from nothing`);
  set({ carried: null, healed: [] });
  patchPreset({ rows: [] });
}
export function setLaneExcluded(trackId: string, excluded: boolean): void {
  const p = useLightAct.getState().preset;
  if (!p) return;
  patchPreset({ excludedTrackIds: excluded ? [...new Set([...p.excludedTrackIds, trackId])] : p.excludedTrackIds.filter((id) => id !== trackId), rows: excluded ? p.rows.filter((r) => r.sourceTrackId !== trackId) : p.rows });
}
export function setExportOption(patch: Partial<Pick<LightActExportPreset, 'holdToLayerEnd' | 'errorTarget' | 'stepRampMs'>>): void { patchPreset(patch); }

/** One button: check → bake → verified backup → new project beside the original → audit of the keys that were written. */
export async function runExport(mode: 'export' | 'package' = 'export'): Promise<void> {
  const s = useLightAct.getState();
  const c = songContext();
  if (!s.catalog || !s.preset || !c?.timing) return;
  const song = c.song;
  abort = new AbortController();
  // frozen here: nothing after this line reads the live song, the mood faders or another song (the moods go to the
  // job by name as well — the snapshot keeps their faders, and the job's check names what it bakes in)
  const moods = useMoods.getState().moods;
  const snapshot = captureSnapshot({ songId: c.id, songTitle: song.name, durationSeconds: c.duration, beatDur: c.timing.beatDur, tempoMap: c.timing.tempoMap, tracks: c.tracks, groups: c.groups, moods });
  logBakedMoods([c.id]);
  set({ job: { state: 'evaluating', progress: 0, message: 'evaluating the lanes' }, result: null, error: '' });
  let result: ExportResult;
  try {
    result = await runLightActExport({
      runner, bake: bakeInWorker(makeBakeWorker), snapshot, tracks: snapshot.tracks.map((t) => c.tracks.find((x) => x.id === t.id)!).filter(Boolean), groups: c.groups,
      catalog: s.catalog, reports: reportMap(s.reports), preset: s.preset, moods, appVersion: useAppInfo.getState().version || 'dev', projectName: useProject.getState().name || 'Untitled show', showOffset: song.tcOffset || '00:00:00:00',
      mode, signal: abort.signal, onState: (state, progress, message) => set({ job: { state, progress, message } }),
    });
  } catch (e) {
    const h = e as HelperError;
    set({ job: { state: 'failed', progress: 1, message: h.message }, error: h.message });
    return;
  }
  set({ result, job: { state: result.state, progress: 1, message: result.error?.message ?? (result.state === 'ready' ? 'package validated — import pending' : 'project copy created') } });
  if (result.state === 'complete' && result.artifacts) log('info', 'keyframes', `LightAct · ${result.nativeKeys} keys in ${result.audits.length} controls → ${result.artifacts.outputPath} · backup ${result.artifacts.backupPath}`);
  else if (result.error) log('warn', 'keyframes', `LightAct export · ${result.error.code} · ${result.error.message}`);
  if (result.state === 'stale') void readProject(s.preset.projectPath);      // a saved-again project: refresh and revalidate, never edit a hash by hand
}
export function cancelExport(): void { abort?.abort(); }

// ---------- several songs ----------

const sessionOf = (s: LightActUiState): SongSession => ({ preset: s.preset, parked: s.parked, reports: s.reports, hints: s.hints, healed: s.healed, carried: s.carried, check: s.check });

/** One song as the panel has it now, in view or not. */
export function songSession(id: string, s: LightActUiState = useLightAct.getState()): SongSession | undefined {
  return id === s.songId ? sessionOf(s) : s.sessions[id];
}

/** Show another song's lanes and bindings. Nothing about playback changes: the song need not be the active one. */
export function selectSong(id: string): Promise<void> { return inTurn(() => selectSongNow(id)); }
async function selectSongNow(id: string): Promise<void> {
  const s = useLightAct.getState();
  if (id === s.songId || !useApp.getState().songs.some((x) => x.id === id)) return;
  const sessions = { ...s.sessions, ...(s.songId ? { [s.songId]: sessionOf(s) } : {}) };
  const next = sessions[id];
  set({ songId: id, sessions, ...(next ?? EMPTY_SESSION), result: null, job: null });
  if (!s.catalog) return;
  if (!next?.preset) {
    const { preset, carried } = loadPreset(songContext(id), s.catalog, s.catalog.project_path ?? s.preset?.projectPath ?? '');
    set({ preset, carried });
    if (preset && findTimeline(s.catalog, preset.destination)) await chooseDestinationNow(preset.destination); else recheck();
  } else recheck();
}

/** A song that has something to export: a lane with keys, or a parameter. */
export function songHasLanes(id: string): boolean {
  const d = songDataFor(id);
  return d.kfTracks.some((t) => t.keys.length > 0) || d.paramGroups.length > 0;
}

/**
 * Every song of the set list that has lanes gets its session — saved bindings, the timeline that carries its name,
 * the graphs, the check — so the panel can say what is ready before anything is exported. One song after the
 * other through the same code as the one in view; the selection is put back at the end.
 */
export function prepareAll(): Promise<void> { return inTurn(prepareAllNow); }
async function prepareAllNow(): Promise<void> {
  {
    const back = viewSongId();
    for (const song of useApp.getState().songs) {
      const s = useLightAct.getState();
      if (!s.catalog) break;
      if (song.id === back || s.sessions[song.id]?.check || !songHasLanes(song.id)) continue;
      await selectSongNow(song.id);
    }
    if (back && useLightAct.getState().songId !== back) await selectSongNow(back);
  }
}

/** "Hold the last value to the layer end" for every ticked song that has bindings [0.72.1]. Returns those songs; the one in view stays in view. */
export async function holdEverySong(on: boolean): Promise<string[]> {
  const done: string[] = [];
  await inTurn(async () => {
    await prepareAllNow();
    const back = viewSongId();
    for (const song of useApp.getState().songs) {
      const s = useLightAct.getState();
      if (s.skipped.includes(song.id) || !songSession(song.id, s)?.preset?.rows.length) continue;
      await selectSongNow(song.id);
      setExportOption({ holdToLayerEnd: on });
      done.push(song.id);
    }
    if (back && useLightAct.getState().songId !== back) await selectSongNow(back);
  });
  return done;
}

export function setSongSkipped(id: string, skipped: boolean): void {
  const s = useLightAct.getState();
  set({ skipped: skipped ? [...new Set([...s.skipped, id])] : s.skipped.filter((x) => x !== id) });
}

/** A song an export can take: bindings, a check that passes, and a binding that is not left out. */
const goesOut = (session: SongSession | undefined): session is SongSession => !!session?.preset && !!session.check?.ok && session.check.rows.some((r) => !r.row.excluded);

/** What EXPORT ALL would take: the songs with bindings whose check passes, minus the skipped ones. */
export function batchSongs(s: LightActUiState = useLightAct.getState()): { id: string; session: SongSession }[] {
  const all = { ...s.sessions, ...(s.songId ? { [s.songId]: sessionOf(s) } : {}) };
  return useApp.getState().songs.filter((x) => !s.skipped.includes(x.id)).map((x) => ({ id: x.id, session: all[x.id] }))
    .filter((x): x is { id: string; session: SongSession } => goesOut(x.session));
}

/** One export for the whole show: every ready song into its own timeline, one backup, one new project. */
export async function runExportAll(): Promise<void> {
  const s = useLightAct.getState();
  if (!s.catalog) return;
  // one mood stack for every song of the export, frozen with the snapshots and handed to the job by name
  const moods = useMoods.getState().moods;
  const songs = batchSongs(s).map(({ id, session }) => {
    const c = songContext(id)!;
    const snapshot = captureSnapshot({ songId: c.id, songTitle: c.song.name, durationSeconds: c.duration, beatDur: c.timing!.beatDur, tempoMap: c.timing!.tempoMap, tracks: c.tracks, groups: c.groups, moods });
    return { snapshot, tracks: snapshot.tracks.map((t) => c.tracks.find((x) => x.id === t.id)!).filter(Boolean), groups: c.groups, reports: reportMap(session.reports), preset: session.preset!, showOffset: c.song.tcOffset || '00:00:00:00', moods };
  });
  if (!songs.length) return;
  logBakedMoods(songs.map((x) => x.snapshot.songId));
  abort = new AbortController();
  set({ job: { state: 'evaluating', progress: 0, message: `evaluating ${songs.length} song${songs.length === 1 ? '' : 's'}` }, result: null, batch: null, error: '' });
  let batch: BatchResult;
  try {
    batch = await runLightActBatch({ runner, bake: bakeInWorker(makeBakeWorker), songs, catalog: s.catalog, appVersion: useAppInfo.getState().version || 'dev', projectName: useProject.getState().name || 'Untitled show',
      signal: abort.signal, onState: (state, progress, message) => set({ job: { state, progress, message } }) });
  } catch (e) {
    const h = e as HelperError;
    set({ job: { state: 'failed', progress: 1, message: h.message }, error: h.message });
    return;
  }
  set({ batch, job: { state: batch.state, progress: 1, message: batch.error?.message ?? `project copy created · ${batch.songs.length} songs` } });
  if (batch.state === 'complete' && batch.artifacts) log('info', 'keyframes', `LightAct · ${batch.songs.length} songs · ${batch.nativeKeys} keys in ${batch.songs.reduce((n, x) => n + x.audits.length, 0)} controls → ${batch.artifacts.outputPath} · backup ${batch.artifacts.backupPath}`);
  else if (batch.error) log('warn', 'keyframes', `LightAct export · ${batch.error.code} · ${batch.error.message}`);
  if (batch.state === 'stale' && s.preset) void readProject(s.preset.projectPath);
}

export async function revealArtifact(path: string): Promise<void> { if (isNative()) await invoke('revealPath', [path]).catch(() => undefined); }

/** Open the generated copy. Separate from the export, and only with a LightAct the user pointed at. */
export async function openCopy(): Promise<void> {
  const st = useLightAct.getState();
  const r = st.result?.artifacts ? st.result : st.batch?.artifacts ? { ...st.batch, milestones: st.batch.milestones } : null;
  if (!r?.artifacts) return;
  let exe = usePrefs.getState().lightactExe || '';
  if (!exe) { exe = await pick('The LightAct program (LightAct.exe)', '*.exe', 'C:\\Program Files'); if (!exe) return; setLightactExe(exe); }
  const out = await openInLightAct(exe, r.artifacts.outputPath);
  if (!out.ok) { set({ error: out.error || 'LightAct did not start.' }); if (/Choose the LightAct program/.test(out.error || '')) setLightactExe(''); return; }
  if (st.result?.artifacts) set({ result: { ...st.result, milestones: { ...st.result.milestones, opened: true } } });
  else if (st.batch) set({ batch: { ...st.batch, milestones: { ...st.batch.milestones, opened: true } } });
  log('info', 'keyframes', `LightAct started on ${r.artifacts.outputPath} — nothing was closed and nothing plays until you press play there`);
}

/** The user's own observations. A written file proves neither. */
export function markMilestone(which: 'playbackChecked' | 'visualResultAccepted', value: boolean): void {
  const r = useLightAct.getState().result;
  if (r) set({ result: { ...r, milestones: { ...r.milestones, [which]: value } } });
}

// ---------- the project's OSC IN list (OSC COMMANDS › LIGHTACT PROJECT) ----------

/**
 * LightAct's OSC IN addresses, read from a saved project with the same helper command the export uses. Its own
 * state: reading the list must not disturb an export that is being prepared. It starts from the project the export
 * panel is on, so the two agree without a second pick.
 */
export interface LightActOscState { catalog: LaCatalog | null; busy: boolean; error: string; readAt: number }
export const useLightActOsc = create<LightActOscState>(() => ({ catalog: null, busy: false, error: '', readAt: 0 }));

/** READ PROJECT… (ask = a file dialog) / ↻ (the same project again). */
export async function readOscProject(opts: { path?: string; ask?: boolean } = {}): Promise<void> {
  const la = useLightAct.getState();
  const known = useLightActOsc.getState().catalog?.project_path || la.catalog?.project_path || la.preset?.projectPath || '';
  const project = opts.path || (!opts.ask && known) || await pick('Saved LightAct project', '*.la', known || usePrefs.getState().home);
  if (!project) return;
  useLightActOsc.setState({ busy: true, error: '' });
  try {
    const catalog = await runner.run<LaCatalog>({ command: 'catalog', project });
    useLightActOsc.setState({ catalog, busy: false, readAt: Date.now() });
    log('info', 'routing', `LightAct project read · ${catalog.osc_in?.length ?? 0} OSC IN address${(catalog.osc_in?.length ?? 0) === 1 ? '' : 'es'} · ${project}`);
  } catch (e) {
    useLightActOsc.setState({ busy: false, error: (e as Error).message });
  }
}

/** Every song of the set list as the linker sees it: its lanes, what its export bindings tie to which control, its timeline. */
export function oscLinkSongs(catalog: LaCatalog | null): OscLinkSong[] {
  if (!catalog) return [];
  return useApp.getState().songs.map((song) => {
    const c = songContext(song.id);
    const tracks = c?.tracks ?? [];
    const presets = songDataFor(song.id).lightactPresets ?? [];
    return {
      id: song.id, name: song.name,
      lanes: tracks.map((t, i) => ({ id: t.id, name: t.name.trim() || `Track ${i + 1}`, color: t.color })),
      bound: presets.flatMap((p) => p.rows.map((r) => ({ trackId: r.sourceTrackId, variableId: r.variableId, variableName: r.variableName, ...(r.choices ? { choices: r.choices.map((x) => x.id) } : {}) }))),
      timelineId: matchTimeline(catalog, song.name)?.timelineId ?? null,
    };
  });
}
