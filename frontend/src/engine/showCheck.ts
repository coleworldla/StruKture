/**
 * SHOW CHECK [0.39.0] — is the show ready? The runner reads the show once (engine/showCheckContext.ts), runs every
 * check of the registry (engine/showChecks) over that plain data, settles what takes a moment (a grace before a
 * finding counts, a hold after it clears), and publishes the verdict for the top bar's chip, the SHOW CHECK panel, the
 * LOG and get_show_check. It only reads: the one place SHOW CHECK changes anything is engine/showCheckActions.ts,
 * on an operator's click.
 *
 * Cadence: a setTimeout chain (30 s, sooner while a finding is being confirmed or a held one is due to drop), a run
 * 1.5 s after a project opens or changes, 3 s after the window comes back, after every fix, on CHECK NOW. One run at a
 * time: requests during a run fold into one queued run. Timer runs skip while the window is minimised.
 */
import { CHECKING_CHIP, chipOf, itemKey, orderShowItems, publishShowReport, setShowAcks, setShowCheckRunning, useShowCheck, verdictOf, type ShowItem, type ShowNotChecked, type ShowReport, type ShowSeverity } from './showCheckStore';
import { useProject } from './projectStore';
import { log } from '@/log/log';
import { AREA_SUMMARIES, isSkip, machineReport, SHOW_CHECKS, type AsyncNeed, type CheckDef, type RawFinding, type ShowCtx, type SliceKey } from './showChecks';
import { fetchNeeds, readShowContext, resetShowContextCaches, resetShowContextForTest } from './showCheckContext';

export type RunReason = 'timer' | 'project' | 'visible' | 'chip' | 'panel' | 'check-now' | 'fix' | 'mcp';
export interface RunRequest { reason: RunReason; deep?: boolean; operator?: boolean }

/** How a slice reads in a NOT CHECKED line: "could not read ‹label›". */
const SLICE_LABELS: Record<SliceKey, string> = {
  project: 'the project', songs: 'the set list', library: 'the song library', transport: 'the transport', settings: 'the settings', timecode: 'the timecode engines',
  audio: 'the audio outputs', midi: 'MIDI', routes: 'the routes', decks: 'DECK SYNC and the capture', integrations: 'the integrations', mcp: 'the MCP server',
  machine: "this computer's readings",
};
const DEEP_ONLY: ReadonlySet<AsyncNeed> = new Set(['outputsRefresh', 'library', 'essSongs', 'files', 'arenaCompile']);

const CYCLE_MS = 30000;
const DEBOUNCE_MS = 1500;
const VISIBLE_MS = 3000;
const STUCK_MS = 15000;
const SLOW_MS = 50;
const LOG_GAP_MS = 5000;

// ---------- persistence (pure) ----------

/** `held` = it had cleared and stays counted for its check's holdMs after lastSeen; `episodes` = when each of its finding's episodes was first seen */
export interface MemEntry { firstSeen: number; lastSeen: number; confirmed: boolean; last: RawFinding; held?: boolean; episodes?: Map<string, number> }
/** per check id, on the performance.now() clock */
export type PersistMem = Map<string, MemEntry>;

export interface PersistEntry<D extends Pick<CheckDef, 'id' | 'graceMs' | 'holdMs'> = CheckDef> {
  def: D;
  /** this run's finding (null = none) */
  finding: RawFinding | null;
  /** NOT CHECKED this run: its memory stays as it was */
  skipped?: boolean;
  /**
   * with `skipped`: it could not run (minimised, a slice or a read that did not answer, the check threw) — what it counted
   * still counts, as last seen (`stale`). Without, the check ran and cannot tell yet (what it was about changed since)
   */
  carry?: boolean;
  /** with `carry`: its memory's finding as refined this pass — what it counts now (the memory keeps the one it found) */
  refined?: RawFinding;
  /** dropped because a check it defers to found something: its memory goes, no hold */
  suppressed?: boolean;
}

/** `holdUntil` = perf ms a held finding drops at; `stale` = carried from memory, its check could not run this pass */
export interface Persisted<D> { def: D; finding: RawFinding; state: 'counted' | 'checking'; firstSeen: number; confirmAt?: number; held?: boolean; holdUntil?: number; stale?: boolean }

const graceOf = (def: Pick<CheckDef, 'graceMs'>, f: RawFinding): number => {
  try { return Math.max(0, typeof def.graceMs === 'function' ? def.graceMs(f) : def.graceMs ?? 0); } catch { return 0; }
};

/** A check that could not run this pass: whether its memory still counts — it was confirmed, and a hold it is in has not ended. */
function carries(prev: MemEntry | undefined, hold: number, nowPerf: number): prev is MemEntry {
  return !!prev?.confirmed && !(prev.held && nowPerf - prev.lastSeen >= hold);
}

/**
 * Anti-flap. A finding counts once it has held for its grace (time-based: CHECK NOW cannot shortcut it), BEING
 * CONFIRMED until then; a change of severity, reason or subjects keeps the first-seen time (an escalation of a
 * confirmed finding counts at once) — but a finding with `episodes` counts from the oldest one it still holds, and one
 * that holds none of the last sight's is new (its grace again). A finding that clears goes at once, unless it was
 * counted and its check holds: then it stays counted for holdMs after it was last seen. A check not in `entries`
 * (gated out) loses its memory. A check NOT CHECKED this run keeps it; one that could not run (`carry`) keeps counting what it counted, as it was last
 * seen (`stale`): a check that cannot run (minimised, a read that did not answer in time) is never a pass — only a run
 * that sees it gone is.
 */
export function applyPersistence<D extends Pick<CheckDef, 'id' | 'graceMs' | 'holdMs'>>(mem: PersistMem, entries: readonly PersistEntry<D>[], nowPerf: number): { mem: PersistMem; out: Persisted<D>[] } {
  const next: PersistMem = new Map();
  const out: Persisted<D>[] = [];
  for (const e of entries) {
    const prev = mem.get(e.def.id);
    if (e.skipped) {
      // a check it defers to found something: it says nothing and forgets, as when it runs
      if (e.suppressed || !prev) continue;
      const hold = e.def.holdMs ?? 0;
      // a hold ends on time, run or not
      if (prev.held && nowPerf - prev.lastSeen >= hold) continue;
      next.set(e.def.id, prev);
      if (e.carry && prev.confirmed) out.push({ def: e.def, finding: e.refined ?? prev.last, state: 'counted', firstSeen: prev.firstSeen, stale: true, ...(prev.held ? { holdUntil: prev.lastSeen + hold } : {}) });
      continue;
    }
    if (e.finding) {
      const eps = e.finding.episodes?.length ? new Map(e.finding.episodes.map((k) => [k, prev?.episodes?.get(k) ?? nowPerf])) : undefined;
      const goesOn = !!prev && (!eps || [...eps.keys()].some((k) => prev.episodes?.has(k)));
      const firstSeen = eps ? Math.min(...eps.values()) : prev?.firstSeen ?? nowPerf;
      const grace = graceOf(e.def, e.finding);
      const confirmed = (goesOn && !!prev?.confirmed) || nowPerf - firstSeen >= grace;
      next.set(e.def.id, { firstSeen, lastSeen: nowPerf, confirmed, last: e.finding, ...(eps ? { episodes: eps } : {}) });
      out.push(confirmed ? { def: e.def, finding: e.finding, state: 'counted', firstSeen } : { def: e.def, finding: e.finding, state: 'checking', firstSeen, confirmAt: firstSeen + grace });
      continue;
    }
    const hold = e.def.holdMs ?? 0;
    if (!e.suppressed && prev?.confirmed && hold > 0 && nowPerf - prev.lastSeen < hold) {
      next.set(e.def.id, { ...prev, held: true });
      out.push({ def: e.def, finding: prev.last, state: 'counted', firstSeen: prev.firstSeen, held: true, holdUntil: prev.lastSeen + hold });
    }
  }
  return { mem: next, out };
}

// ---------- evaluation (pure) ----------

export interface EvalResult {
  items: ShowItem[];
  notChecked: ShowNotChecked[];
  passed: number;
  notApplicable: number;
  mem: PersistMem;
  /** checks whose gate or run threw */
  failures: { id: string; msg: string }[];
  /** perf ms the earliest finding being confirmed counts at (null = none) */
  nextConfirmAt: number | null;
  /** perf ms the earliest held finding drops at (null = none) */
  holdEndsAt: number | null;
}

const notChecked = (def: CheckDef, why: string): ShowNotChecked => ({ id: def.id, area: def.area, title: def.title, why });

/**
 * One pass over the registry: gates, runs, suppression (a check whose `suppressedBy` found something this run says
 * nothing), persistence and ACKNOWLEDGE (a counted warning whose key is acknowledged is listed, not counted; a problem
 * cannot be). Every gate and run in its own try/catch: one that throws is NOT CHECKED, the others still run.
 */
export function evaluateShowChecks(list: readonly CheckDef[], ctx: ShowCtx, opts: { mem: PersistMem; acks: Readonly<Record<string, true>> }): EvalResult {
  const nc: ShowNotChecked[] = [];
  const failures: { id: string; msg: string }[] = [];
  const entries: PersistEntry[] = [];
  let notApplicable = 0;
  for (const def of list) {
    // could not run: what it counted stays counted (carry)
    const cannot = (why: string) => { nc.push(notChecked(def, why)); entries.push({ def, finding: null, skipped: true, carry: true }); };
    const broken = def.reads.find((k) => ctx.failed[k] !== undefined);
    if (broken) { cannot(`could not read ${SLICE_LABELS[broken]}`); continue; }
    let inUse: boolean;
    try { inUse = !!def.gate(ctx); } catch (e) {
      failures.push({ id: def.id, msg: (e as Error)?.message || String(e) });
      cannot('the check itself failed'); continue;
    }
    if (!inUse) { notApplicable++; continue; }
    if (def.live && ctx.hidden) { cannot('the window is minimised — live readings pause while it is'); continue; }
    let r: ReturnType<CheckDef['run']>;
    try { r = def.run(ctx); } catch (e) {
      failures.push({ id: def.id, msg: (e as Error)?.message || String(e) });
      cannot('the check itself failed'); continue;
    }
    if (isSkip(r)) {
      nc.push(r.fix ? { ...notChecked(def, r.skip), fix: r.fix } : notChecked(def, r.skip));
      // a read it needs did not answer: it could not run. Any other Skip is the check's own word that it cannot tell
      // now — what it found was about something that has changed since (another target, a relinked file)
      entries.push({ def, finding: null, skipped: true, carry: !!def.needs?.some((n) => ctx.needs.timedOut.includes(n)) });
      continue;
    }
    entries.push({ def, finding: r });
  }
  // suppression, order-independent: decided on what was found before anything is dropped — a counted finding whose check
  // could not run this pass still counts (applyPersistence), so it still speaks for the checks that defer to it
  const found = new Set(entries.filter((e) => e.finding || (e.carry && carries(opts.mem.get(e.def.id), e.def.holdMs ?? 0, ctx.perf))).map((e) => e.def.id));
  for (const e of entries) if ((e.finding || e.carry) && e.def.suppressedBy?.some((id) => id !== e.def.id && found.has(id))) { e.finding = null; e.suppressed = true; }
  // a check that stands down only for what another one reports: its finding again, knowing what the others found — a
  // carried one too (its check could not run), narrowed to what no other check reports now. A carried one with nothing
  // left is kept as it was: its check cannot look, so what it counted may still be there, and SHOW CHECK never reads OK
  // over a problem it carried (the other check may only be confirming, or clear while this one still cannot run). One
  // that throws keeps the finding it had: never less than it found
  for (const e of entries) {
    if (!e.def.refine || e.suppressed) continue;
    const prev = opts.mem.get(e.def.id);
    const carried = !e.finding && e.carry && carries(prev, e.def.holdMs ?? 0, ctx.perf) ? prev.last : null;
    if (!e.finding && !carried) continue;
    try {
      const r = e.def.refine(ctx, found, carried ?? undefined);
      if (carried) { if (r) e.refined = r; }
      else if (!r) { e.finding = null; e.suppressed = true; }
      else e.finding = r;
    } catch (err) { failures.push({ id: e.def.id, msg: (err as Error)?.message || String(err) }); }
  }
  const { mem, out } = applyPersistence(opts.mem, entries, ctx.perf);
  const held = out.filter((o) => o.held).length;
  const passed = entries.filter((e) => !e.skipped && !e.suppressed && !e.finding).length - held;
  const why = new Map(nc.map((n) => [n.id, n.why]));
  let nextConfirmAt: number | null = null;
  let holdEndsAt: number | null = null;
  const items = out.map((o) => {
    const severity: ShowSeverity = o.finding.severity ?? o.def.severity;
    const subjects = o.finding.subjects ?? [];
    const key = itemKey(o.def.id, severity, subjects);
    const state: ShowItem['state'] = o.state === 'checking' ? 'checking' : severity === 'info' ? 'note' : severity === 'warning' && opts.acks[key] ? 'acknowledged' : 'counted';
    if (o.confirmAt != null) nextConfirmAt = nextConfirmAt == null ? o.confirmAt : Math.min(nextConfirmAt, o.confirmAt);
    if (o.holdUntil != null) holdEndsAt = holdEndsAt == null ? o.holdUntil : Math.min(holdEndsAt, o.holdUntil);
    const item: ShowItem = {
      key, id: o.def.id, area: o.def.area, severity, title: o.finding.title ?? o.def.title, detail: o.finding.detail, subjects, fix: o.finding.fix,
      since: Math.round(ctx.now - (ctx.perf - o.firstSeen)), state,
    };
    if (o.finding.also) item.also = o.finding.also;
    if (o.state === 'checking' && o.confirmAt != null) item.confirmAt = Math.round(ctx.now + (o.confirmAt - ctx.perf));
    if (o.stale) item.stale = why.get(o.def.id) ?? 'its check could not run now';
    return item;
  });
  return { items: orderShowItems(items), notChecked: nc, passed: Math.max(0, passed), notApplicable, mem, failures, nextConfirmAt, holdEndsAt };
}

/** The needs of the checks whose gate is true now (deep-only ones only on a deep run). */
export function neededBy(list: readonly CheckDef[], ctx: ShowCtx): Set<AsyncNeed> {
  const out = new Set<AsyncNeed>();
  for (const def of list) {
    if (!def.needs?.length || def.reads.some((k) => ctx.failed[k] !== undefined)) continue;
    let inUse = false;
    try { inUse = !!def.gate(ctx); } catch { inUse = false; }
    if (!inUse) continue;
    for (const n of def.needs) if (ctx.deep || !DEEP_ONLY.has(n)) out.add(n);
  }
  return out;
}

// ---------- module state ----------

let defsOverride: readonly CheckDef[] | null = null;
const registry = (): readonly CheckDef[] => defsOverride ?? SHOW_CHECKS;

let mem: PersistMem = new Map();
let memo: ShowCtx['memo']['ltcFrames'] = null;
let lastPath: string | null = null;
let lastSongId: string | null | undefined;
let lastDeepAt = 0;
/** perf ms of the next change a run sees by itself: a finding being confirmed counts, a held one drops (null = none) */
let nextSettleAt: number | null = null;
let completed = 0;
let bgPending = false;
/**
 * Bumps when a show starts opening (a load) or the open one closes; `judgedGen` is the one the memory is of. A path
 * change alone is the same show saved elsewhere (Save As): only another show forgets what SHOW CHECK knew.
 */
let openGen = 0;
let judgedGen = 0;
const once = new Set<string>();

function logOnce(key: string, msg: string): void {
  if (once.has(key)) return;
  once.add(key);
  log('warn', 'show check', msg);
}

/** Reset what SHOW CHECK remembers of a show: findings settling, samples, acknowledgements, the files looked at. */
function forgetShow(): void {
  mem = new Map();
  memo = null;
  lastSongId = undefined;
  nextSettleAt = null;
  resetShowContextCaches();
  setShowAcks({});
  resetLogRule();
}

// ---------- LOG ----------

let logged: { sig: string; items: Map<string, ShowItem> } | null = null;
let lastLogAt = -Infinity;
let logTimer: ReturnType<typeof setTimeout> | null = null;
let logPending: ShowReport | null = null;

/** Nothing is left to fold into the next line: a line was written, or what the LOG says already matches. */
function dropPendingLog(): void {
  logPending = null;
  if (logTimer) { clearTimeout(logTimer); logTimer = null; }
}

function resetLogRule(): void {
  logged = null;
  dropPendingLog();
}

const countedOf = (r: ShowReport) => r.items.filter((i) => i.state === 'counted' && i.severity !== 'info');
/** the verdict and the keys of what counts toward it (the verdict of the counted items is the report's) */
const sigOfCounted = (counted: readonly ShowItem[]) => `${verdictOf(counted)}|${counted.map((i) => i.key).sort().join(',')}`;
const sigOf = (r: ShowReport) => sigOfCounted(countedOf(r));
const titles = (items: ShowItem[]) => (items.length <= 2 ? items.map((i) => i.title).join(', ') : `${items.slice(0, 2).map((i) => i.title).join(', ')} (+${items.length - 2} more)`);

function counts(items: ShowItem[]): string {
  const p = items.filter((i) => i.severity === 'problem').length, w = items.filter((i) => i.severity === 'warning').length;
  return [p && `${p} problem${p === 1 ? '' : 's'}`, w && `${w} warning${w === 1 ? '' : 's'}`].filter(Boolean).join(', ');
}

function emitLog(r: ShowReport): void {
  // a line now: a change still folding into a later one is in it, or older than it — never written after it
  dropPendingLog();
  const counted = countedOf(r);
  const prev = logged?.items ?? new Map<string, ShowItem>();
  const added = counted.filter((i) => !prev.has(i.key));
  const cleared = [...prev.values()].filter((i) => !counted.some((c) => c.key === i.key));
  const msg = r.verdict === 'OK' ? 'OK — nothing that is in use needs you'
    : `${r.verdict} — ${added.length ? `new: ${titles(added)}` : `cleared: ${titles(cleared)}`} · ${counts(counted)}`;
  const detail = counted.map((i) => `${i.severity.toUpperCase()} · ${i.area} · ${i.title} — ${i.detail}`).join('\n');
  // never 'error': the ERR pill (and the top bar's commit) is for errors, not for a verdict
  log(added.length ? 'warn' : 'info', 'show check', msg, detail);
  logged = { sig: sigOf(r), items: new Map(counted.map((i) => [i.key, i])) };
  lastLogAt = performance.now();
}

/** One LOG line when the verdict or what counts toward it changes — at most one every 5 s, changes in between fold into the next. */
function logRule(r: ShowReport): void {
  const sig = sigOf(r);
  if (!logged) {
    // the first result of a show: an OK says nothing — nor does a first result still folding (it ended OK)
    if (r.verdict === 'OK') { logged = { sig, items: new Map() }; dropPendingLog(); return; }
  } else if (sig === logged.sig) {
    dropPendingLog();
    return;
  }
  const wait = lastLogAt + LOG_GAP_MS - performance.now();
  if (wait <= 0) { emitLog(r); return; }
  logPending = r;
  if (!logTimer) logTimer = setTimeout(() => { logTimer = null; const p = logPending; logPending = null; if (p && (!logged || sigOf(p) !== logged.sig)) emitLog(p); }, wait);
}

// ---------- one run ----------

let token = 0;
let current: { token: number; startedAt: number; req: RunRequest; promise: Promise<ShowReport | null> } | null = null;
let queued: { req: RunRequest; promise: Promise<ShowReport | null>; resolve: (r: ShowReport | null) => void } | null = null;

const isHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

/** Two requests as one run: deep / operator OR-ed, and a reason other than the timer's wins (a timer run skips while minimised). */
const mergeReq = (a: RunRequest, b: RunRequest): RunRequest => ({ reason: a.reason === 'timer' ? b.reason : a.reason, deep: !!a.deep || !!b.deep, operator: !!a.operator || !!b.operator });

/** A show is being opened: the load replaces the workspace, so the last report is the show it replaces — CHECKING… until the new one is judged. */
function showOpening(): void {
  if (useShowCheck.getState().report || !useShowCheck.getState().chip) publishShowReport(null, CHECKING_CHIP);
}

/** The report get_show_check and the panel read (null = no project, or not checked yet). */
export function lastShowReport(): ShowReport | null {
  return useShowCheck.getState().report;
}

/** Date ms of the last finished deep run (0 = none this show): opening the panel runs one when it is older than 60 s. */
export function lastDeepRunAt(): number {
  return lastDeepAt;
}

/**
 * Check the show now. A run in flight takes the request into one queued run (deep / operator OR-ed) and returns
 * that run's promise; a run in flight for 15 s is taken for dead and replaced. A finished run is never handed out
 * again: an MCP refresh straight after an edit sees the edit.
 */
export function runShowCheck(req: RunRequest): Promise<ShowReport | null> {
  if (current && performance.now() - current.startedAt > STUCK_MS) {
    current = null;
    setShowCheckRunning(false);
    logOnce('stuck', 'a check run did not finish in 15 s — starting again');
  }
  if (current) {
    if (queued) {
      queued.req = mergeReq(queued.req, req);
      return queued.promise;
    }
    let resolve!: (r: ShowReport | null) => void;
    const promise = new Promise<ShowReport | null>((r) => { resolve = r; });
    queued = { req: { ...req }, promise, resolve };
    return promise;
  }
  return start(req);
}

function start(req: RunRequest): Promise<ShowReport | null> {
  const t = ++token;
  const promise = doRun(req, t).catch((e: unknown) => {
    logOnce(`run:${(e as Error)?.message}`, `a check run failed · ${(e as Error)?.message || String(e)}`);
    return lastShowReport();
  }).finally(() => {
    if (current?.token !== t) return;
    current = null;
    setShowCheckRunning(false);
    const q = queued;
    queued = null;
    if (q) { void start(q.req).then(q.resolve); return; }
    scheduleNext();
  });
  current = { token: t, startedAt: performance.now(), req, promise };
  return promise;
}

async function doRun(req: RunRequest, t: number): Promise<ShowReport | null> {
  const P = useProject.getState();
  // bridge calls made before the host handshake hang (projectStore.ts)
  if (!P.booted) return null;
  if (!P.started) {
    if (lastPath !== null) { lastPath = null; forgetShow(); }
    publishShowReport(null, null);
    return null;
  }
  if (P.loading) { openGen++; showOpening(); return null; }
  if (lastPath === null || openGen !== judgedGen) {
    // another show (one opened, or the last one closed): what SHOW CHECK knew was of the show before
    lastPath = P.path;
    judgedGen = openGen;
    lastDeepAt = 0;
    forgetShow();
    publishShowReport(null, CHECKING_CHIP);
  } else {
    // a path change with no show opened is this show saved elsewhere (Save As, SAVE AS…): its acknowledgements, the
    // findings settling, the samples and the files looked at all stay
    lastPath = P.path;
    if (!useShowCheck.getState().chip) publishShowReport(lastShowReport(), CHECKING_CHIP);
  }
  const gen = openGen;
  const hidden = isHidden();
  if (hidden && req.reason === 'timer') return lastShowReport();
  const deep = !!req.deep, operator = !!req.operator;
  setShowCheckRunning(true);
  if (bgPending) {
    // after a project load the background pass marks the songs whose files are gone: judge them once it is through
    bgPending = false;
    try { const songs = await import('./songs'); await songs.backgroundLoading(); } catch { /* judged as they are */ }
  }
  const t0 = performance.now();
  const ctx = await readShowContext({ deep, operator, hidden }, memo);
  const t1 = performance.now();
  for (const [k, msg] of Object.entries(ctx.failed)) logOnce(`slice:${k}`, `could not read ${SLICE_LABELS[k as SliceKey]} · ${msg}`);
  const list = registry();
  await fetchNeeds(ctx, neededBy(list, ctx), { budgetMs: deep ? 6000 : 2000 });
  const t2 = performance.now();
  if (t !== token) return lastShowReport();   // replaced while it waited
  // a show began opening (or closed) while it waited: what it read is the show before — CHECKING… stays until the new one is judged
  const Pn = useProject.getState();
  if (openGen !== gen || Pn.loading || !Pn.started) return lastShowReport();
  if (ctx.songs.playingId !== lastSongId) {
    if (lastSongId !== undefined) for (const def of list) if (def.resetOnSongChange) mem.delete(def.id);
    lastSongId = ctx.songs.playingId;
  }
  const ev = evaluateShowChecks(list, ctx, { mem, acks: useShowCheck.getState().acks });
  // the run (from the read on) is SHOW CHECK's own doing: a pause in it, and the host's answers meanwhile, are not the show's [0.40.0]
  const ranTo = performance.now();
  void import('./machineHealth').then((m) => m.noteBusy('check', 'SHOW CHECK run', t0, ranTo)).catch(() => undefined);
  mem = ev.mem;
  nextSettleAt = ev.nextConfirmAt == null ? ev.holdEndsAt : ev.holdEndsAt == null ? ev.nextConfirmAt : Math.min(ev.nextConfirmAt, ev.holdEndsAt);
  for (const f of ev.failures) logOnce(`check:${f.id}`, `check ${f.id} failed · ${f.msg}`);
  const frames = ctx.tc.nativeLtc.status?.renderedFrames;
  memo = frames == null ? null : memo && memo.value === frames ? memo : { value: frames, at: ctx.perf };
  let checked: ShowReport['checked'] = [];
  try { checked = AREA_SUMMARIES(ctx); } catch { checked = []; }
  const report: ShowReport = {
    verdict: verdictOf(ev.items), checkedAt: Date.now(), deep, durationMs: Math.round(performance.now() - t0), items: ev.items, notChecked: ev.notChecked,
    checked, passed: ev.passed, notApplicable: ev.notApplicable, factoryRoutes: ctx.routes.factoryOn, app: ctx.app, platform: ctx.platform, browser: !ctx.native, hidden, show: ctx.project.name,
    // this computer's readings behind the machine findings [0.40.0]; left out when they cannot be put together
    machine: (() => { try { return machineReport(ctx); } catch { return undefined; } })(),
  };
  publishShowReport(report, chipOf(report));
  if (deep) lastDeepAt = report.checkedAt;
  logRule(report);
  const syncMs = (t1 - t0) + (performance.now() - t2);
  // the first run of a session also loads the modules it reads: not a slow check
  if (completed++ > 0 && syncMs > SLOW_MS) logOnce('slow', `SHOW CHECK took ${Math.round(syncMs)} ms`);
  return report;
}

// ---------- ACKNOWLEDGE (session only, warnings only) ----------

/** The last report again with the acknowledgements as they are now (no new run); `key` = the item acknowledged or counted again. */
function restate(key: string): void {
  const r = lastShowReport();
  if (!r) return;
  const acks = useShowCheck.getState().acks;
  const items = r.items.map((i): ShowItem => (i.severity !== 'warning' || (i.state !== 'counted' && i.state !== 'acknowledged') ? i : { ...i, state: acks[i.key] ? 'acknowledged' : 'counted' }));
  const next: ShowReport = { ...r, items, verdict: verdictOf(items) };
  publishShowReport(next, chipOf(next));
  // an acknowledgement has its own LOG line: what the LOG last said takes it in, so no verdict line repeats it — and a
  // change still folding into the next line is written as the report is now, never as it was before the click
  if (logged) {
    const said = new Map(logged.items);
    const now = countedOf(next).find((i) => i.key === key);
    if (now) said.set(key, now); else said.delete(key);
    logged = { sig: sigOfCounted([...said.values()]), items: said };
  }
  logRule(next);
}

/**
 * ACKNOWLEDGE: leave a counted warning for tonight — it stops counting until it changes (another song, route or port,
 * or an escalation) or StruKture restarts. Never saved. A problem cannot be acknowledged. Returns whether it is now.
 */
export function acknowledgeShowItem(key: string): boolean {
  const s = useShowCheck.getState();
  const item = s.report?.items.find((i) => i.key === key);
  if (!item || item.severity !== 'warning' || (item.state !== 'counted' && item.state !== 'acknowledged')) return false;
  if (s.acks[key]) return true;
  setShowAcks({ ...s.acks, [key]: true });
  restate(key);
  log('info', 'show check', `acknowledged for tonight: ${item.title}`);
  return true;
}

/** UNDO: count an acknowledged warning again. */
export function unacknowledgeShowItem(key: string): boolean {
  const s = useShowCheck.getState();
  if (!s.acks[key]) return false;
  const acks = { ...s.acks };
  delete acks[key];
  setShowAcks(acks);
  restate(key);
  const item = s.report?.items.find((i) => i.key === key);
  log('info', 'show check', `counted again: ${item?.title ?? key.split('|')[0]}`);
  return true;
}

// ---------- scheduling ----------

let session: { stop: () => void } | null = null;
let chainTimer: ReturnType<typeof setTimeout> | null = null;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
const soonTimers = new Set<ReturnType<typeof setTimeout>>();
let debounceReq: RunRequest | null = null;

function scheduleNext(): void {
  if (chainTimer) { clearTimeout(chainTimer); chainTimer = null; }
  if (!session) return;
  const P = useProject.getState();
  if (!P.booted || !P.started) return;
  // minimised, a timer run would only skip: the window coming back brings its own run (+3 s). Otherwise the next run
  // lands where a finding being confirmed counts or a held one drops, when that is sooner than the 30 s
  const delay = isHidden() || nextSettleAt == null ? CYCLE_MS : Math.max(1000, Math.min(CYCLE_MS, nextSettleAt - performance.now() + 200));
  chainTimer = setTimeout(() => { chainTimer = null; void runShowCheck({ reason: 'timer' }); }, delay);
}

function debounce(req: RunRequest): void {
  if (!session) return;
  debounceReq = debounceReq ? mergeReq(debounceReq, req) : req;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => { debounceTimer = null; const r = debounceReq!; debounceReq = null; void runShowCheck(r); }, DEBOUNCE_MS);
}

/** A run `ms` from now (a fix was pressed, the window came back). */
export function showCheckSoon(ms: number, reason: RunReason = 'fix'): void {
  if (!session) return;
  const t = setTimeout(() => { soonTimers.delete(t); void runShowCheck({ reason }); }, ms);
  soonTimers.add(t);
}

/**
 * Start SHOW CHECK (App mount). Waits for the project — booted, started, not loading — before its first run; returns
 * the stop. A second start before the stop is the same session (StrictMode mounts twice). Never throws.
 */
export function startShowCheck(): () => void {
  try {
    if (session) return session.stop;
    const unsubProject = useProject.subscribe((s, prev) => {
      // another show: a load began, or the open show closed (File › New) — a run still in flight judges the show before
      if ((s.loading && !prev.loading) || (prev.started && !s.started)) openGen++;
      if (s.loading && !prev.loading && s.booted && s.started) showOpening();
      const loaded = prev.loading && !s.loading;
      if (!loaded && s.started === prev.started && s.booted === prev.booted && s.path === prev.path) return;
      if (loaded) bgPending = true;
      debounce(loaded ? { reason: 'project', deep: true, operator: false } : { reason: 'project' });
    });
    const onVisibility = () => {
      if (isHidden()) return;
      // the live readings paused while the window was minimised: what was only being confirmed settles again from now;
      // what counted stays counted until a run sees it gone — restoring the window fixes nothing
      for (const def of registry()) if (def.live && !mem.get(def.id)?.confirmed) mem.delete(def.id);
      showCheckSoon(VISIBLE_MS, 'visible');
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
    const stop = () => {
      if (!session || session.stop !== stop) return;
      session = null;
      unsubProject();
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
      if (chainTimer) { clearTimeout(chainTimer); chainTimer = null; }
      if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
      debounceReq = null;
      for (const t of soonTimers) clearTimeout(t);
      soonTimers.clear();
      dropPendingLog();
    };
    session = { stop };
    // the first run waits for the background pass of the project that opened at boot
    bgPending = true;
    const P = useProject.getState();
    if (P.booted && P.started && !P.loading) debounce({ reason: 'project', deep: true, operator: false });
    return stop;
  } catch {
    return () => {};
  }
}

// ---------- tests ----------

/** Test hook: run these checks instead of the registry (null = the registry). */
export function setShowChecksForTest(list: readonly CheckDef[] | null): void {
  defsOverride = list;
}

/** Test hook: forget everything — the session's memory, the runs, the once-only LOG lines, the published report. */
export function resetShowCheckForTest(): void {
  session?.stop();
  session = null;
  current = null;
  queued = null;
  token++;
  lastPath = null;
  lastDeepAt = 0;
  openGen = 0;
  judgedGen = 0;
  completed = 0;
  bgPending = false;
  once.clear();
  lastLogAt = -Infinity;
  forgetShow();
  resetShowContextForTest();
  useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 });
}
