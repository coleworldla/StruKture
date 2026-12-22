/**
 * NOTCH BRIDGE [0.34.0] — the panel's state and the actions behind its buttons. The rules are in notchBridge.ts; this
 * file connects them to the live song, the helper (Helpers/notch, run by NotchBridgeService) and the live link
 * (NotchLinkServer on 127.0.0.1:47910).
 *
 *   project ›  a Notch project (.dfx) and one of its compositions, inspected by the helper
 *   CREATE LANES  KEYFRAMES lanes named for the chosen properties, one key each at the saved value (one undo step)
 *   SAVE NOTCH ASSET  StruKture Link.js, the node the user drags into the composition once
 *   PREPARE  <project>_WORK.dfx: the copy to open in Notch for TEST LIVE
 *   TEST LIVE  the live link: Notch follows the playhead and plays the lanes as they are edited
 *   BAKE  <project>_BAKED.dfx: the lanes as native Notch keyframes, the link node off
 *   RENDER  NotchRenderNodeCLI on the baked copy, the song's audio beside it
 *   CREATE NOTCH PROJECT  a Notch project with a receiver for every OSC message of the show (notchOscStore.ts)
 *
 * The source project is never written: every output is a new file beside it, and one that exists is replaced only
 * after a yes (the panel asks; an MCP call says replace: true).
 */
import { create } from 'zustand';
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { basename, dirname, exists, fs, join } from '@/persist/fs';
import { LS, readJSON, writeJSON } from '@/persist/local';
import { log } from '@/log/log';
import { useApp } from '@/store/app';
import { E, type KfTrack } from './state';
import { SECCOLORS } from './analysis';
import { bumpKeyframes, useKeyframes } from './keyframes';
import { pushUndo } from './notes';
import { useMoods } from './moods';
import { now, useTransport } from './clock';
import { songSwitchingIn } from './transportReading';
import { isStandbyNow } from './backupGate';
import { preferredPython } from './lightactHelper';
import { exactModeString } from './parameterEvaluation';
import {
  NOTCH_CODECS, NOTCH_PRECISION, findNotchNode, normalizedValue, notchLaneName, notchLanes, notchLanesBody, notchSongOf, parseNotchLaneName, propertyRange,
  resolveNotchLanes, siblingPath, type NotchBinding, type NotchCodec, type NotchComposition, type NotchInspect, type NotchNode, type NotchPrecision, type NotchProperty, type NotchResolve, type NotchSong,
} from './notchBridge';

// ---------- settings (this device) ----------

export interface NotchRenderSettings { width: number; height: number; codec: NotchCodec; audio: boolean; alpha: boolean; fromSec: number; toSec: number | null }
export interface NotchSettings {
  project: string;
  composition: string;
  /** NotchRenderNodeCLI.exe; '' = the newest Notch install */
  cli: string;
  /** the composition's frame rate: BAKE places keys between its frames, RENDER renders at it */
  fps: number;
  /** BAKE also unlinks modifiers that drive a baked property */
  detachDrivers: boolean;
  /** BAKE › PRECISION [0.41.0]: how closely the keys follow a fast move (NOTCH_PRECISION: the helper's placement tolerance) */
  precision: NotchPrecision;
  render: NotchRenderSettings;
}
const DEFAULTS: NotchSettings = {
  project: '', composition: '', cli: '', fps: 30, detachDrivers: false, precision: 'standard',
  render: { width: 1920, height: 1080, codec: 'h264', audio: true, alpha: false, fromSec: 0, toSec: null },
};
const LS_KEY = LS.notch;

function readSettings(): NotchSettings {
  const s = readJSON<Partial<NotchSettings>>(LS_KEY, {});
  const r: Partial<NotchRenderSettings> = s.render ?? {};
  const d = DEFAULTS.render;
  const num = (v: unknown, def: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi ? v : def);
  return {
    project: typeof s.project === 'string' ? s.project : DEFAULTS.project,
    composition: typeof s.composition === 'string' ? s.composition : DEFAULTS.composition,
    cli: typeof s.cli === 'string' ? s.cli : DEFAULTS.cli,
    fps: num(s.fps, DEFAULTS.fps, 1, 240),
    detachDrivers: s.detachDrivers === true,
    precision: s.precision === 'fine' ? 'fine' : 'standard',
    render: {
      width: Math.round(num(r.width, d.width, 16, 16384)), height: Math.round(num(r.height, d.height, 16, 16384)),
      codec: NOTCH_CODECS.some((c) => c.id === r.codec) ? r.codec as NotchCodec : d.codec,
      audio: r.audio !== false, alpha: r.alpha === true, fromSec: num(r.fromSec, d.fromSec, 0, 1e6), toSec: r.toSec == null ? null : num(r.toSec, 0, 0, 1e6) || null,
    },
  };
}

// ---------- state ----------

export type NotchAction = 'osc' | 'inspect' | 'prepare' | 'bake' | 'render';
export interface NotchProgress {
  progress: number; stage: string; frame?: number; frames?: number;
  /** Date.now() when the job started, and when (and at which frame) the render's first frame was reported */
  startedAt?: number; firstFrameAt?: number; firstFrame?: number;
}

const clock = (sec: number) => { const s = Math.max(0, Math.round(sec)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

/**
 * The busy bar's words and fill. A RENDER while it renders frames: the share of the range's frames done, the frame,
 * the time it has taken and - after a few frames - about how long is left, from the pace since its first frame (the
 * opacity probe and the start-up are not counted in the pace). Any other stage: the job's share done and the stage.
 */
export function progressLine(p: NotchProgress | null, now: number): { pct: number; text: string } {
  if (!p) return { pct: 0, text: '' };
  if (p.frames && p.frame !== undefined) {
    const pct = Math.max(0, Math.min(100, Math.floor((100 * p.frame) / p.frames)));
    let text = `${pct} % · frame ${p.frame} of ${p.frames}`;
    if (p.startedAt !== undefined) text += ` · ${clock((now - p.startedAt) / 1000)}`;
    const done = p.frame - (p.firstFrame ?? 0);
    if (p.firstFrameAt !== undefined && done >= 5 && now - p.firstFrameAt >= 2000 && p.frame < p.frames)
      text += ` · about ${clock((((now - p.firstFrameAt) / done) * (p.frames - p.frame)) / 1000)} left`;
    return { pct, text };
  }
  const pct = Math.max(0, Math.min(100, Math.round(p.progress * 100)));
  return { pct, text: `${pct} % · ${p.stage}` };
}
export interface NotchReport { action: NotchAction; at: string; ok: boolean; lines: string[]; out?: string; result?: Record<string, unknown>; error?: string; /** CREATE NOTCH PROJECT's: the show it is about */ show?: string }
export interface NotchLinkStatus {
  running: boolean; live?: boolean; port: number; error?: string; lanesVersion?: string; lastRequestAgoSec?: number;
  notch?: { connected?: boolean; paused?: boolean; secondsAgo?: number; composition?: string; applied?: number; missing?: string[]; fps?: number; err?: number; rate?: number; jumps?: number; playing?: number; notch?: string; version?: string };
}
export interface NotchConfirm { action: Exclude<NotchAction, 'inspect' | 'osc'>; path: string }

export interface NotchState extends NotchSettings {
  inspect: NotchInspect | null;
  busy: NotchAction | null;
  jobId: string | null;
  progress: NotchProgress | null;
  error: string;
  reports: Partial<Record<NotchAction, NotchReport>>;
  confirm: NotchConfirm | null;
  live: boolean;
  link: NotchLinkStatus | null;
  /** properties ticked for CREATE LANES (`${guid}|${group}|${name}`) with the range each lane will map onto */
  picked: Record<string, { lo: number; hi: number }>;
  filter: string;
  rev: number;
}

export const useNotch = create<NotchState>(() => ({
  ...readSettings(), inspect: null, busy: null, jobId: null, progress: null, error: '', reports: {}, confirm: null, live: false, link: null, picked: {}, filter: '', rev: 0,
}));
const set = (patch: Partial<NotchState>) => useNotch.setState((s) => ({ ...patch, rev: s.rev + 1 }));

export function setNotchSettings(patch: Partial<Omit<NotchSettings, 'render'>> & { render?: Partial<NotchRenderSettings> }): void {
  const s = useNotch.getState();
  const next: NotchSettings = {
    project: patch.project ?? s.project, composition: patch.composition ?? s.composition, cli: patch.cli ?? s.cli,
    fps: patch.fps ?? s.fps, detachDrivers: patch.detachDrivers ?? s.detachDrivers, precision: patch.precision ?? s.precision, render: { ...s.render, ...patch.render },
  };
  set(next);
  writeJSON(LS_KEY, next);
}

export const pickKey = (n: Pick<NotchNode, 'guid'>, p: Pick<NotchProperty, 'group' | 'name'>) => `${n.guid}|${p.group}|${p.name}`;
/** Tick or untick a property for CREATE LANES; a ticked one starts on its own range (exposed, else 0..1). */
export function togglePicked(node: NotchNode, p: NotchProperty, on?: boolean): void {
  const key = pickKey(node, p);
  const picked = { ...useNotch.getState().picked };
  if (on ?? !picked[key]) { const [lo, hi] = propertyRange(p); picked[key] = { lo, hi }; } else delete picked[key];
  set({ picked });
}
/** The range a ticked property's lane will map onto (lo may be above hi: the lane runs the property backwards). */
export function setPickedRange(key: string, patch: Partial<{ lo: number; hi: number }>): void {
  const cur = useNotch.getState().picked[key];
  if (!cur) return;
  const next = { ...cur, ...patch };
  if (!Number.isFinite(next.lo) || !Number.isFinite(next.hi)) return;
  set({ picked: { ...useNotch.getState().picked, [key]: next } });
}
export function setNotchFilter(filter: string): void { set({ filter }); }

// ---------- the composition and the song ----------

/** The chosen composition as the last inspect read it (with its nodes when inspect was for it). */
export function currentComposition(s: NotchState = useNotch.getState()): NotchComposition | null {
  const comps = s.inspect?.compositions ?? [];
  return comps.find((c) => c.name === s.composition) ?? (comps.length === 1 ? comps[0] : null);
}
export function currentNodes(s: NotchState = useNotch.getState()): NotchNode[] {
  return currentComposition(s)?.nodeList ?? [];
}

/** The active song with what the node and the helper need of it; null without one (or before its analysis). */
export function notchSong(): NotchSong | null {
  const A = E.A;
  const song = E.songId ? useApp.getState().songs.find((x) => x.id === E.songId) : undefined;
  if (!A || !song) return null;
  return { id: song.id, name: song.name, durationSec: A.dur || song.dur || 0, beatDur: A.beatDur, tempoMap: A.tempoMap, audioPath: song.missing ? undefined : song.source };
}

/** The active song's lanes against the composition: which bind, which name nothing. */
export function notchBindings(s: NotchState = useNotch.getState(), tracks: readonly KfTrack[] = E.kfTracks): NotchResolve {
  return resolveNotchLanes(currentNodes(s), tracks.map((t) => ({ id: t.id, name: t.name })));
}

// ---------- the helper ----------

interface NativeJob { ok: boolean; jobId?: string; dir?: string; error?: string }
interface NativeJobStatus { ok: boolean; state?: 'created' | 'running' | 'done' | 'failed' | 'cancelled'; progress?: number; stage?: string; frame?: number; frames?: number; message?: string; resultPath?: string; output?: string; error?: string }
type HelperResult = Record<string, unknown> & { ok: boolean; error?: string };

export function notchAvailable(): { ok: boolean; reason: string } {
  if (!isNative() || !hasNativeFunction('notchJobStart')) return { ok: false, reason: 'The NOTCH BRIDGE runs inside the StruKture desktop app.' };
  return { ok: true, reason: '' };
}

async function runJob(command: NotchAction, job: Record<string, unknown>): Promise<HelperResult> {
  const avail = notchAvailable();
  if (!avail.ok) throw new Error(avail.reason);
  const created = await invoke<NativeJob>('notchJobCreate', []);
  if (!created.ok || !created.jobId || !created.dir) throw new Error(created.error || 'Could not create a Notch helper job.');
  await fs().writeText(join(created.dir, 'job.json'), JSON.stringify(job));
  const started = await invoke<NativeJob>('notchJobStart', [created.jobId, command, preferredPython()]);
  if (!started.ok) throw new Error(started.error || 'The Notch helper could not be started.');
  set({ jobId: created.jobId });
  try {
    for (;;) {
      const st = await invoke<NativeJobStatus>('notchJobStatus', [created.jobId]);
      if (!st.ok) throw new Error(st.error || 'The Notch helper job disappeared.');
      if (st.state === 'running') {
        const p = useNotch.getState().progress;
        if (!p || p.progress !== st.progress || p.stage !== st.stage || p.frame !== st.frame) {
          const first = p?.firstFrameAt !== undefined ? { firstFrameAt: p.firstFrameAt, firstFrame: p.firstFrame }
            : st.frame !== undefined ? { firstFrameAt: Date.now(), firstFrame: st.frame } : {};
          set({ progress: { progress: st.progress ?? 0, stage: st.stage ?? '', startedAt: p?.startedAt ?? Date.now(), ...first, ...(st.frame !== undefined && { frame: st.frame, frames: st.frames }) } });
        }
      }
      if (st.state === 'done' && st.resultPath) return JSON.parse(await fs().readText(st.resultPath)) as HelperResult;
      if (st.state === 'cancelled') throw new Error('Cancelled.');
      if (st.state === 'failed') throw new Error(st.message || 'The Notch helper failed to run.');
      await new Promise((r) => setTimeout(r, 150));
    }
  } finally { set({ jobId: null }); }
}

export function cancelNotchJob(): void {
  const id = useNotch.getState().jobId;
  if (id) void invoke('notchJobCancel', [id]).catch(() => undefined);
}

/** Run one action with the panel's busy / progress / report bookkeeping; the report's lines go to the LOG too. */
async function act(action: NotchAction, job: Record<string, unknown>, describe: (r: HelperResult) => { lines: string[]; out?: string }): Promise<NotchReport> {
  if (useNotch.getState().busy) throw new Error(`the NOTCH BRIDGE is busy (${useNotch.getState().busy?.toUpperCase()})`);
  set({ busy: action, progress: { progress: 0, stage: 'starting', startedAt: Date.now() }, error: '', confirm: null });
  const at = new Date().toISOString();
  let report: NotchReport;
  try {
    const r = await runJob(action, job);
    if (!r.ok) throw new Error(r.error || `${action} failed`);
    const d = describe(r);
    report = { action, at, ok: true, lines: d.lines, out: d.out, result: r };
    log('info', 'notch', `${action.toUpperCase()} — ${d.lines[0] ?? 'done'}`);
    for (const line of d.lines.slice(1)) log('info', 'notch', `  ${line}`);
  } catch (e) {
    const error = (e as Error).message;
    report = { action, at, ok: false, lines: [error], error };
    log('warn', 'notch', `${action.toUpperCase()} — ${error}`);
    set({ error });
  }
  set({ busy: null, progress: null, reports: { ...useNotch.getState().reports, [action]: report } });
  return report;
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
/** A share of a range as a percent: two significant digits below a thousandth of a percent (a FINE bake's 2.4e-9 reads 2.4e-7 %) [0.41.0]. */
export const pct = (x: number) => (x === 0 ? '0 %' : x < 1e-5 ? `${(x * 100).toPrecision(2)} %` : `${(x * 100).toFixed(x < 0.001 ? 4 : 2)} %`);
const arr = <T,>(v: unknown): T[] => (Array.isArray(v) ? v as T[] : []);

// ---------- project and composition ----------

/** Read the project's compositions (and, with one chosen, its nodes and number properties). */
export async function inspectNotch(project = useNotch.getState().project, composition: string | null = useNotch.getState().composition || null): Promise<NotchReport> {
  if (!project) throw new Error('choose a Notch project (.dfx) first');
  setNotchSettings({ project });
  const report = await act('inspect', { project, ...(composition && { composition }) }, (r) => {
    const ins = r as unknown as NotchInspect;
    const c = ins.compositions.find((x) => x.name === ins.composition);
    return { lines: [c ? `${basename(project)} › ${c.name}: ${c.nodeList?.length ?? 0} nodes, ${c.nodeList?.reduce((n, x) => n + x.properties.length, 0) ?? 0} number properties` : `${basename(project)}: ${ins.compositions.length} compositions — choose one`] };
  });
  if (report.ok && report.result) {
    const ins = report.result as unknown as NotchInspect;
    set({ inspect: ins, picked: {} });
    if (ins.composition) setNotchSettings({ composition: ins.composition });
    else if (composition && !ins.compositions.some((c) => c.name === composition)) setNotchSettings({ composition: '' });
  }
  return report;
}

export async function pickNotchProject(): Promise<void> {
  if (!isNative()) return;
  const cur = useNotch.getState().project;
  let path = '';
  try { path = (await invoke<string>('pickFile', ['Notch project', '*.dfx', cur ? dirname(cur) : ''])) || ''; } catch { path = ''; }
  if (!path) return;
  setNotchSettings({ project: path, composition: '' });
  set({ inspect: null });
  await inspectNotch(path, null);
}

export async function chooseComposition(name: string): Promise<void> {
  setNotchSettings({ composition: name });
  if (name) await inspectNotch(useNotch.getState().project, name);
}

// ---------- CREATE LANES ----------

export interface CreatedLanes { created: { id: string; name: string; value: number }[]; skipped: { name: string; why: string }[] }

/**
 * A KEYFRAMES lane for each property: named `Node › Property [lo..hi]` (the group named when the node has two of that
 * name), one linear key at beat 0 on the property's saved value. A property a lane already drives is skipped. One
 * undo step for all of them.
 */
export function createNotchLanes(props: readonly { node: NotchNode; prop: NotchProperty; lo?: number; hi?: number }[]): CreatedLanes {
  const out: CreatedLanes = { created: [], skipped: [] };
  if (!E.songId) throw new Error('open a song first — the lanes are the song’s');
  const taken = new Set(E.kfTracks.map((t) => t.name.trim().toLowerCase()));
  const bound = new Set(notchBindings().bindings.map((b) => `${b.node}|${b.group}|${b.property}`.toLowerCase()));
  const nodes = currentNodes();
  const make: KfTrack[] = [];
  for (const { node, prop, lo: wantLo, hi: wantHi } of props) {
    const [dLo, dHi] = propertyRange(prop);
    const lo = wantLo ?? dLo, hi = wantHi ?? dHi;
    const name = notchLaneName(node.node, prop, lo, hi);
    const label = `${node.node} › ${prop.name}`;
    if (prop.channels !== 1) { out.skipped.push({ name: label, why: `${prop.channels} channels — a lane drives a one-channel number` }); continue; }
    if (taken.has(name.toLowerCase())) { out.skipped.push({ name, why: 'a lane of that name exists' }); continue; }
    if (bound.has(`${node.node}|${prop.group}|${prop.name}`.toLowerCase())) { out.skipped.push({ name: label, why: 'a lane drives it already' }); continue; }
    // the name must read back as this very property (a node named with › or / would not)
    const back = parseNotchLaneName(name);
    const backNode = back ? findNotchNode(nodes, back.node) : null;
    if (!back || backNode?.guid !== node.guid) { out.skipped.push({ name: label, why: 'the node’s name does not read back from a lane name (rename the node in Notch)' }); continue; }
    const value = normalizedValue(prop, lo, hi);
    const i = E.kfTracks.length + make.length;
    make.push({ id: newLaneId(make), name, addr: '', color: SECCOLORS[i % SECCOLORS.length], smooth: false, keys: [[0, value, 'linear']] });
    taken.add(name.toLowerCase());
    out.created.push({ id: make[make.length - 1].id, name, value });
  }
  if (make.length) {
    pushUndo({ label: 'NOTCH BRIDGE › CREATE LANES' });
    E.kfTracks.push(...make);
    bumpKeyframes();
    log('info', 'notch', `CREATE LANES — ${make.length} lane${make.length === 1 ? '' : 's'}: ${make.map((t) => t.name).join(', ')}`);
  }
  for (const s of out.skipped) log('info', 'notch', `CREATE LANES — skipped ${s.name}: ${s.why}`);
  set({ picked: {} });
  return out;
}
function newLaneId(pending: readonly KfTrack[]): string {
  let id = '';
  do id = 'kt' + Math.round(Math.random() * 1e6); while (E.kfTracks.some((t) => t.id === id) || pending.some((t) => t.id === id));
  return id;
}

/** CREATE LANES for the ticked properties. */
export function createPickedLanes(): CreatedLanes {
  const picked = useNotch.getState().picked;
  const list = currentNodes().flatMap((node) => node.properties.filter((p) => picked[pickKey(node, p)]).map((prop) => ({ node, prop, ...picked[pickKey(node, prop)] })));
  return createNotchLanes(list);
}

// ---------- SAVE NOTCH ASSET ----------

export async function saveNotchAsset(dest?: string): Promise<{ ok: boolean; path?: string; error?: string }> {
  if (!isNative() || !hasNativeFunction('notchSaveAsset')) return { ok: false, error: 'SAVE NOTCH ASSET works inside the desktop app.' };
  let path = dest ?? '';
  if (!path) {
    const project = useNotch.getState().project;
    try { path = (await invoke<string>('pickSaveFile', ['Save the StruKture Link node', '*.js', project ? dirname(project) : '', 'StruKture Link.js'])) || ''; } catch { path = ''; }
    if (!path) return { ok: false };
  }
  const r = await invoke<{ ok: boolean; path?: string; error?: string }>('notchSaveAsset', [path]);
  if (r.ok) log('info', 'notch', `SAVE NOTCH ASSET — ${r.path}: drag it into the composition's Nodegraph, name the node "StruKture Link", save the project`);
  else log('warn', 'notch', `SAVE NOTCH ASSET — ${r.error}`);
  set({});
  return r;
}

// ---------- PREPARE / BAKE / RENDER ----------

/**
 * What a PREPARE or a BAKE gets of the song: the bound lanes with the keys they play (the moods that are up in them),
 * every mode spelled exactly [0.41.0] — a bend in full digits, so the helper bakes the curve StruKture plays (the live
 * link's body keeps Notch's 3-decimal spelling).
 */
function songJob(): { song: Record<string, unknown>; lanes: Record<string, unknown>[]; bound: NotchBinding[] } {
  const song = notchSong();
  if (!song) throw new Error('open a song with its analysis first — the lanes and the timing are the song’s');
  if (!currentNodes().length) throw new Error('choose the Notch project and its composition first');
  const { bindings } = notchBindings();
  const lanes = notchLanes(E.kfTracks, bindings, useMoods.getState().moods, exactModeString);
  return { song: notchSongOf(song), lanes: lanes.map((l) => ({ id: l.id, name: l.name, smooth: l.smooth, keys: l.keys })), bound: bindings };
}

/** BAKE's job.json [0.41.0]: the song's bound lanes, the output beside the project, the frame rate and PRECISION's tolerance. */
export function notchBakeJob(s: NotchState = useNotch.getState()): Record<string, unknown> {
  const job = songJob();
  return {
    project: s.project, composition: s.composition, song: job.song, lanes: job.lanes, out: bakedPath(s.project), replace: true,
    fps: s.fps, detachDrivers: s.detachDrivers, tol: NOTCH_PRECISION[s.precision].tol,
  };
}

export const workPath = (project = useNotch.getState().project) => siblingPath(project, '_WORK');
export const bakedPath = (project = useNotch.getState().project) => siblingPath(project, '_BAKED');
export function renderPath(s: NotchState = useNotch.getState()): string {
  const codec = NOTCH_CODECS.find((c) => c.id === s.render.codec) ?? NOTCH_CODECS[0];
  return siblingPath(s.project, '_BAKED', codec.ext);
}

/** Refuse an output that exists unless replacing was said; the panel turns the refusal into its REPLACE? question. */
async function guardOutput(action: NotchConfirm['action'], path: string, replace: boolean): Promise<boolean> {
  if (replace || !(await exists(path).catch(() => false))) return true;
  set({ confirm: { action, path } });
  return false;
}

export async function prepareNotch(replace = false): Promise<NotchReport | null> {
  const s = useNotch.getState();
  const job = songJob();
  const out = workPath(s.project);
  if (!(await guardOutput('prepare', out, replace))) return null;
  return act('prepare', { project: s.project, composition: s.composition, song: job.song, lanes: job.lanes, out, replace: true }, (r) => {
    const cleared = arr<{ keys: number }>(r.clearedKeys).reduce((n, x) => n + x.keys, 0);
    const lines = [`${basename(String(r.out))} — ${r.bound} linked propert${r.bound === 1 ? 'y' : 'ies'}, ${cleared} key${cleared === 1 ? '' : 's'} cleared on them, ${mmss(Number(job.song.durationSec))} long, opaque`];
    const links = arr<string>(r.linkNodes);
    lines.push(links.length ? `StruKture Link node: ${links.join(', ')}${arr(r.linkScripts).length ? ' (its script refreshed)' : ''}` : String(r.note ?? 'no StruKture Link node in the composition yet'));
    for (const p of arr<string>(r.problems)) lines.push(p);
    lines.push('open it in Notch Builder, then TEST LIVE');
    return { lines, out: String(r.out) };
  });
}

export async function bakeNotch(replace = false): Promise<NotchReport | null> {
  const s = useNotch.getState();
  const job = notchBakeJob(s);
  const out = String(job.out);
  if (!(await guardOutput('bake', out, replace))) return null;
  const precision = NOTCH_PRECISION[s.precision].label;
  return act('bake', job, (r) => {
    const rows = arr<{ lane: string; notchKeys?: number; skipped?: string; selfCheck?: { maxError: number } }>(r.bindings);
    const baked = rows.filter((x) => x.notchKeys !== undefined);
    const keys = baked.reduce((n, x) => n + (x.notchKeys ?? 0), 0);
    const lines = [`${basename(String(r.out))} — ${baked.length} lane${baked.length === 1 ? '' : 's'} baked as ${keys} Notch keys; worst difference ${pct(Number(r.worstSelfCheck ?? 0))} of a range at ${s.fps} fps, precision ${precision}; ${r.verified ? 'read back and verified' : 'NOT verified on read-back'}`];
    for (const x of baked) lines.push(`${x.lane}: ${x.notchKeys} keys, worst ${pct(x.selfCheck?.maxError ?? 0)}`);
    for (const x of rows.filter((y) => y.skipped)) lines.push(`${x.lane}: ${x.skipped}`);
    for (const d of arr<{ property: string; driver: string; detached: boolean }>(r.drivers)) lines.push(d.detached ? `${d.property}: ${d.driver} unlinked` : `${d.property}: still driven by ${d.driver} — it may override the keys (UNLINK DRIVERS)`);
    const off = arr<string>(r.disabledLinkNodes);
    if (off.length) lines.push(`switched off in the copy: ${off.join(', ')}`);
    for (const p of arr<string>(r.problems)) lines.push(p);
    return { lines, out: String(r.out) };
  });
}

export interface RenderOptions { fromSec?: number; toSec?: number | null; replace?: boolean }

/** RENDER the baked copy (BAKE first). A long render reports frame by frame; CANCEL stops NotchRenderNodeCLI. */
export async function renderNotch(o: RenderOptions = {}): Promise<NotchReport | null> {
  const s = useNotch.getState();
  const song = notchSong();
  if (!song) throw new Error('open the song first — RENDER takes its length and its audio');
  const baked = bakedPath(s.project);
  if (!(await exists(baked).catch(() => false))) throw new Error(`${basename(baked)} is not there yet — BAKE first`);
  const out = renderPath(s);
  if (!(await guardOutput('render', out, !!o.replace))) return null;
  const fromSec = o.fromSec ?? s.render.fromSec;
  const toSec = o.toSec !== undefined ? o.toSec : s.render.toSec;
  const songRow = useApp.getState().songs.find((x) => x.id === song.id);
  return act('render', {
    project: baked, composition: s.composition, out, song: notchSongOf(song), fps: s.fps, size: [s.render.width, s.render.height], codec: s.render.codec,
    fromSec, toSec: toSec ?? song.durationSec, audio: s.render.audio, alpha: s.render.alpha, cli: s.cli || undefined, replace: true, probe: true,
    audioChannel: songRow?.channel === 'left' || songRow?.channel === 'right' ? songRow.channel : null,
  }, (r) => {
    const rr = (r.render ?? {}) as { seconds?: number; frames?: number };
    const probe = (r.opacityProbe ?? {}) as { fullyOpaque?: boolean; alphaMin?: number };
    const audio = (r.audio ?? {}) as { ok?: boolean; why?: string; channel?: string };
    const stills = (r.stills ?? r.frames ?? {}) as { blackFrames?: string[]; static?: boolean };
    const lines = [`${basename(String(r.output ?? out))} — ${mmss(fromSec)}–${mmss(toSec ?? song.durationSec)} at ${s.fps} fps in ${mmss(rr.seconds ?? 0)}`];
    lines.push(probe.fullyOpaque ? 'opacity probe: every pixel opaque' : `opacity probe: NOT opaque (alpha down to ${probe.alphaMin ?? '?'}) — check the Root's Background Colour and Composition Alpha`);
    if (r.audio) lines.push(audio.ok ? `the song's audio from ${mmss(fromSec)}${audio.channel && audio.channel !== 'stereo' ? ` (its ${audio.channel} side)` : ''}` : `no audio: ${audio.why}`);
    if (stills.blackFrames?.length || stills.static) lines.push(`stills: ${stills.blackFrames?.length ?? 0} black${stills.static ? ' — and the picture never changes' : ''}`);
    return { lines, out: String(r.output ?? out) };
  });
}

/** OPEN FOLDER: the file selected in Explorer. */
export function revealNotchOutput(path: string): void {
  if (path && isNative()) void invoke('revealPath', [path]).catch(() => undefined);
}

export function answerConfirm(yes: boolean): void {
  const c = useNotch.getState().confirm;
  set({ confirm: null });
  if (!c || !yes) return;
  const run = c.action === 'prepare' ? prepareNotch(true) : c.action === 'bake' ? bakeNotch(true) : renderNotch({ replace: true });
  void run.catch((e) => set({ error: (e as Error).message }));
}

// ---------- TEST LIVE: the live link ----------

let stopLive: (() => void) | null = null;

/** the last transport sent, while TEST LIVE is on */
let lastTransport: Record<string, unknown> | null = null;

/**
 * The transport as the node reads it (NotchLinkServer runs the position on between pushes). While a song switch is under
 * way the clock is the incoming song's at 0 s and the lanes Notch has are still the previous song's: Notch holds where it
 * was, paused, until the next song is in — as Unreal and SHOTZ do [0.64.0].
 */
function transportState(): Record<string, unknown> {
  if (lastTransport && songSwitchingIn() !== null) return { ...lastTransport, playing: false };
  lastTransport = readTransport();
  return lastTransport;
}
function readTransport(): Record<string, unknown> {
  const t = useTransport.getState();
  const song = E.songId ? useApp.getState().songs.find((x) => x.id === E.songId) : undefined;
  return {
    positionSec: now(), playing: t.playing, rate: t.rateV / 100, durationSec: t.dur,
    loopEnabled: t.loopOn && t.loopA !== null && t.loopB !== null, loopStartSec: t.loopA ?? 0, loopEndSec: t.loopB ?? t.dur,
    song: song ? { id: song.id, name: song.name } : null,
  };
}

/** TEST LIVE on: the link on 127.0.0.1:47910, the lanes pushed when they change, the playhead 20 times a second. */
export async function startNotchLive(): Promise<NotchLinkStatus> {
  if (!isNative() || !hasNativeFunction('notchLinkStart')) throw new Error('TEST LIVE works inside the desktop app.');
  const status = await invoke<NotchLinkStatus>('notchLinkStart', [true]);
  set({ link: status });
  if (!status.running) {
    const error = status.error || 'the live link did not start';
    set({ live: false, error });
    log('warn', 'notch', `TEST LIVE — ${error}`);
    throw new Error(error);
  }
  if (stopLive) return status;
  let stopped = false, sendingT = false, lastVersion = '', lanesTimer: ReturnType<typeof setTimeout> | null = null, songId = E.songId;
  const pushLanes = () => {
    lanesTimer = null;
    if (stopped) return;
    const song = notchSong();
    if (!song) return;
    const { body, version } = notchLanesBody(song, E.kfTracks, notchBindings().bindings, useMoods.getState().moods);
    if (version === lastVersion) return;
    lastVersion = version;
    void invoke('notchLinkSetLanes', [body, version]).catch(() => { lastVersion = ''; });
  };
  // an edit while dragging changes the store at the frame rate: the lanes go at most ten times a second
  const lanesSoon = () => { if (!lanesTimer && !stopped) lanesTimer = setTimeout(pushLanes, 100); };
  const pushTransport = () => {
    if (stopped || sendingT) return;
    if (E.songId !== songId) { songId = E.songId; lanesSoon(); }
    sendingT = true;
    void invoke('notchLinkTransport', [transportState()]).catch(() => undefined).finally(() => { sendingT = false; });
  };
  const stopKeys = useKeyframes.subscribe(lanesSoon);
  const stopMoods = useMoods.subscribe(lanesSoon);
  const stopNotch = useNotch.subscribe((s, p) => { if (s.inspect !== p.inspect || s.composition !== p.composition) lanesSoon(); });
  const stopTransport = useTransport.subscribe((s, p) => { if (s.playing !== p.playing || s.posRev !== p.posRev || s.rateV !== p.rateV || s.loopOn !== p.loopOn) pushTransport(); });
  const tick = setInterval(pushTransport, 50);
  const poll = setInterval(() => {
    void invoke<NotchLinkStatus>('notchLinkStatus', []).then((link) => { if (!stopped) set({ link }); }).catch(() => undefined);
  }, 500);
  pushLanes();
  pushTransport();
  stopLive = () => {
    stopped = true;
    lastTransport = null;
    if (lanesTimer) clearTimeout(lanesTimer);
    clearInterval(tick); clearInterval(poll);
    stopKeys(); stopMoods(); stopNotch(); stopTransport();
  };
  set({ live: true, error: '' });
  log('info', 'notch', `TEST LIVE on — the StruKture Link node in Notch reads 127.0.0.1:${status.port}`);
  return status;
}

/** TEST LIVE off: the node in Notch lets go (Notch plays on its own, the lanes no longer applied); the port stays StruKture's. */
export async function stopNotchLive(): Promise<void> {
  stopLive?.();
  stopLive = null;
  if (isNative() && hasNativeFunction('notchLinkStop')) {
    try { set({ link: await invoke<NotchLinkStatus>('notchLinkStop', []) }); } catch { /* already gone */ }
  }
  if (useNotch.getState().live) log('info', 'notch', 'TEST LIVE off — Notch plays on its own');
  set({ live: false });
}

/**
 * At start, for anyone who has used the bridge (a Notch project chosen): listen on the link's port with TEST LIVE off,
 * so a StruKture Link node in a paused Notch finds StruKture at once and TEST LIVE can be switched on before play.
 * Quiet: a port someone else holds is said when TEST LIVE is switched on.
 */
export async function bootNotchLink(): Promise<void> {
  if (!isNative() || !hasNativeFunction('notchLinkStart') || !useNotch.getState().project) return;
  try { set({ link: await invoke<NotchLinkStatus>('notchLinkStart', [false]) }); } catch { /* said at TEST LIVE */ }
}

/** One line for the status strip: the link, and what the node in Notch last said. */
export function linkLine(link: NotchLinkStatus | null, live: boolean): { text: string; tone: 'off' | 'wait' | 'ok' | 'bad' } {
  if (!live) return { text: 'TEST LIVE off', tone: 'off' };
  if (!link?.running) return { text: link?.error || 'the live link is not running', tone: 'bad' };
  // BACKUP [0.43.0]: the host keeps TEST LIVE off on a STANDBY computer; the wish stands for a takeover
  if (link.live === false && isStandbyNow()) return { text: 'TEST LIVE held — this computer is STANDBY; it comes back at a takeover', tone: 'wait' };
  const n = link.notch;
  if (!n?.connected) return { text: n?.secondsAgo !== undefined ? `waiting for Notch — last heard ${Math.round(n.secondsAgo)} s ago` : `waiting for Notch on 127.0.0.1:${link.port} — open the _WORK copy with its StruKture Link node`, tone: 'wait' };
  if (n.paused) return { text: `Notch ${n.notch ?? ''} · ${n.composition ?? '?'} · paused with StruKture — press play`, tone: 'ok' };
  const missing = n.missing?.length ? ` · missing: ${n.missing.join(', ')}` : '';
  return { text: `Notch ${n.notch ?? ''} · ${n.composition ?? '?'} · ${n.applied ?? 0} lane${n.applied === 1 ? '' : 's'} applied · ${n.fps?.toFixed(0) ?? '?'} fps · sync ${n.err !== undefined ? `${n.err.toFixed(1)} ms` : '?'}${missing}`, tone: n.missing?.length ? 'wait' : 'ok' };
}

/** Everything a model (notch_status) or the status strip needs at once. */
export function notchStatus(): Record<string, unknown> {
  const s = useNotch.getState();
  const comp = currentComposition(s);
  const r = notchBindings(s);
  return {
    project: s.project || null, composition: comp?.name ?? (s.composition || null), notchBuild: s.inspect?.build ?? null,
    compositions: s.inspect?.compositions.map((c) => c.name) ?? [], nodes: comp?.nodeList?.length ?? 0,
    root: comp?.root ?? null, linkNodes: comp?.linkNodes ?? [],
    song: notchSong() ? { id: notchSong()!.id, name: notchSong()!.name } : null,
    bindings: r.bindings.map((b) => ({ lane: b.lane, node: b.node, group: b.group, property: b.property, lo: b.lo, hi: b.hi, rangeFrom: b.rangeFrom, integer: b.integer, drivenBy: b.drivenBy, projectKeys: b.projectKeys })),
    unmatchedLanes: r.unmatched, problems: r.problems,
    outputs: { work: s.project ? workPath(s.project) : null, baked: s.project ? bakedPath(s.project) : null, render: s.project ? renderPath(s) : null },
    live: { on: s.live, ...linkLine(s.link, s.live), link: s.link },
    busy: s.busy, progress: s.progress, lastReports: Object.fromEntries(Object.entries(s.reports).map(([k, v]) => [k, { ok: v!.ok, at: v!.at, lines: v!.lines, out: v!.out }])),
    settings: { fps: s.fps, detachDrivers: s.detachDrivers, precision: s.precision, tol: NOTCH_PRECISION[s.precision].tol, render: s.render, cli: s.cli || '(the newest Notch install)' },
  };
}
