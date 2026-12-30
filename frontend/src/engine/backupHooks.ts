/**
 * BACKUP STRUKTURE [0.43.0] — the registries the BACKUP's parts meet through: the frame and push hooks tick.ts calls, the
 * analysis and library hooks songs.ts and the library call, the inbox subscriptions, and the role steps run at a
 * promotion, a demotion or a handover. A leaf (type imports only): every part registers here and nobody imports another
 * part. With nothing registered each hook answers as 0.42.0 behaves.
 */
import type { Analysis } from './analysis';
import type { ProjectFile } from './project';
import type { BackupInKind, BackupLiveState, InboxMsgOf, PageShow } from './backupProtocol';

export const hooks: {
  /** tick.ts, first thing each frame: backupGate.noteFrame, then followerFrame (backupNative installs it) */
  frame: ((perfMs: number) => void) | null;
  /** tick.ts, after transportOutTick: the 20 Hz push, rate-limited inside (backupNative) */
  pushFrame: ((perfMs: number) => void) | null;
  /** the follower's frame (backupFollow, P1) */
  followerFrame: ((perfMs: number) => void) | null;
  /** the LIVE computer's analysis of a song (the mirror cache), wins over the library's own while BACKUP is on (backupFiles, P2) */
  analysisFor: ((songId: string, sha: string, channel?: string) => Promise<Analysis | null>) | null;
  /** may this computer analyse the song itself (false on a STANDBY: it waits for the LIVE computer's analysis) */
  mayAnalyse: (songId: string) => boolean;
  /** a write into the song library: write it, queue it until this computer is LIVE and stopped, or skip it (P2) */
  libraryWrite: (songId: string, kind: 'record' | 'analysis' | 'audioCache') => 'write' | 'queue' | 'skip';
  /** an MCP write went through on a LIVE computer (P5 calls it, P2's publisher re-hashes) */
  afterMcpWrite: (tool: string) => void;
  /** saveProjectTo serialised the project: the publisher cuts the big partitions from this snapshot (P2) */
  onSerialized: (file: ProjectFile) => void;
  /** the LIVE page's live state, cheap to call at 20 Hz (its `lv` bumps on a change; backupLive, P3) */
  liveState: (() => BackupLiveState) | null;
  /** what the page is busy with and since when (perf ms): a song loading, a project opening (machineHealth, P2; X9) */
  busy: () => { kind: 'load' | 'project' | string; sinceMs: number } | null;
  /** the show this page holds, with its show id ('' with none open; backupMirror, P2; X2) — null: backupNative's fallback */
  show: (() => PageShow) | null;
} = {
  frame: null,
  pushFrame: null,
  followerFrame: null,
  analysisFor: null,
  mayAnalyse: () => true,
  libraryWrite: () => 'write',
  afterMcpWrite: () => undefined,
  onSerialized: () => undefined,
  liveState: null,
  busy: () => null,
  show: null,
};

// ---------- the inbox ----------

type InboxFn = (msg: never) => void;
const inboxFns = new Map<BackupInKind, Set<InboxFn>>();

/** Hear one kind of inbox message (backupNative dispatches each once, newest-wins kinds in order). Returns the unsubscribe. */
export function onInbox<K extends BackupInKind>(kind: K, fn: (msg: InboxMsgOf<K>) => void): () => void {
  let set = inboxFns.get(kind);
  if (!set) inboxFns.set(kind, (set = new Set()));
  set.add(fn as InboxFn);
  return () => { set!.delete(fn as InboxFn); };
}

/** backupNative only: hand a message to its listeners; one that throws never stops the others. Returns the errors. */
export function emitInbox<K extends BackupInKind>(msg: InboxMsgOf<K>): unknown[] {
  const errs: unknown[] = [];
  for (const fn of inboxFns.get(msg.kind as K) ?? []) { try { (fn as (m: InboxMsgOf<K>) => void)(msg); } catch (e) { errs.push(e); } }
  return errs;
}

// ---------- role steps (§2.12) ----------

export type RoleStep = 'owner' | 'follower' | 'decksync' | 'tcfollow' | 'routing' | 'gates' | 'cues' | 'overrides'
  | 'resolume' | 'notch' | 'blender' | 'unreal' | 'audio' | 'midi-off' | 'undo' | 'library';

/**
 * A role change as the page runs it. `off` (BACKUP switched off) runs the promote steps (X6): the transport is this
 * computer's again and its outputs come up. `handover`: a scheduled handover, `atPerfMs` its instant on the page clock;
 * `fireFloor`: what the old LIVE computer already sent of the song (gates and cues at or before it are not sent again).
 * `stoodBy` (a promotion): the host said STANDBY since the page last came up — this computer followed a LIVE one, so it
 * takes that one's followers over; a page that only booted or stood ambiguous never did.
 */
export interface RoleChange {
  role: 'live' | 'standby' | 'off'; epoch: number; cause: string; forced: boolean;
  handover?: { side: 'demote' | 'promote'; atPerfMs: number }; fireFloor?: { songId: string; sec: number }; stoodBy?: boolean;
}

export const PROMOTE_ORDER: readonly RoleStep[] = ['owner', 'follower', 'decksync', 'tcfollow', 'routing', 'gates', 'cues',
  'overrides', 'resolume', 'notch', 'blender', 'unreal', 'audio', 'undo', 'library'];
export const DEMOTE_ORDER: readonly RoleStep[] = ['midi-off', 'audio', 'owner', 'follower', 'resolume', 'notch', 'blender', 'unreal', 'undo'];

type StepFn = (c: RoleChange) => void | Promise<void>;
const steps = new Map<RoleStep, StepFn[]>();

/** A part's step for a role change (several parts may share a step name; they run in registration order). Returns the unregister. */
export function registerRoleStep(step: RoleStep, fn: StepFn): () => void {
  const list = steps.get(step) ?? [];
  list.push(fn);
  steps.set(step, list);
  return () => { const l = steps.get(step); if (l) steps.set(step, l.filter((f) => f !== fn)); };
}

/** backupNative's ears on the role steps: a step that threw (the LOG says so), and the steps done (the `step` message). */
export interface RoleStepSink { failed(step: RoleStep, err: unknown, c: RoleChange): void; done(c: RoleChange): void }
let sink: RoleStepSink | null = null;
export function setRoleStepSink(s: RoleStepSink | null): void { sink = s; }

let chain: Promise<void> = Promise.resolve();

/**
 * Run the steps of a role change in PROMOTE_ORDER (live, off) or DEMOTE_ORDER (standby), one change after the other: a
 * step that throws is reported and the rest run. Resolves when this change's steps are done. backupNative calls it when
 * the host's word moves the page to the other side (STANDBY or not), never twice for one side.
 */
export function runRoleSteps(c: RoleChange): Promise<void> {
  const order = c.role === 'standby' ? DEMOTE_ORDER : PROMOTE_ORDER;
  chain = chain.then(async () => {
    for (const step of order) {
      for (const fn of steps.get(step) ?? []) {
        try { await fn(c); } catch (e) { try { sink?.failed(step, e, c); } catch { /* the LOG never blocks a step */ } }
      }
    }
    try { sink?.done(c); } catch { /* nor the answer */ }
  });
  return chain;
}

/** Tests: every registry empty, every hook back to its 0.42.0 answer. */
export function resetBackupHooksForTest(): void {
  hooks.frame = null; hooks.pushFrame = null; hooks.followerFrame = null; hooks.analysisFor = null;
  hooks.mayAnalyse = () => true; hooks.libraryWrite = () => 'write'; hooks.afterMcpWrite = () => undefined; hooks.onSerialized = () => undefined;
  hooks.liveState = null; hooks.busy = () => null; hooks.show = null;
  inboxFns.clear();
  steps.clear();
  sink = null;
  chain = Promise.resolve();
}
