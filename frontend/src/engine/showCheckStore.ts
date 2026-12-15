/**
 * SHOW CHECK [0.39.0] — the verdict on the open show and every finding, as the runner (engine/showCheck.ts) last
 * published them. A leaf: zustand and one erased type import, so the top bar's chip reads it without pulling the engine
 * in. The chip object is replaced only when what it shows changes (chipSignature): a re-check that finds the same thing
 * re-renders nothing.
 */
import { create } from 'zustand';
import type { ShowTarget } from './mcpView';

export type ShowSeverity = 'problem' | 'warning' | 'info';
export type ShowVerdict = 'OK' | 'NEEDS ATTENTION' | 'NOT READY';
export type ShowArea = 'BACKUP' | 'PROJECT' | 'SONGS' | 'PLAYBACK' | 'TIMECODE' | 'ROUTING' | 'OUTPUTS' | 'DECKS & LIVE' | 'INTEGRATIONS' | 'MCP';
/** BACKUP first [0.43.0]: which computer is LIVE leads */
export const AREA_ORDER: readonly ShowArea[] = ['BACKUP', 'PROJECT', 'SONGS', 'PLAYBACK', 'TIMECODE', 'ROUTING', 'OUTPUTS', 'DECKS & LIVE', 'INTEGRATIONS', 'MCP'];

/** What a fix button does on the spot (engine/showCheckActions.ts) — only ever on an operator's click. */
export type ShowAction = 'save' | 'save-as' | 'relink' | 'load-song' | 'loop-off' | 'listen-off' | 'tempo-unity' | 'learn-off'
  | 'midi-start' | 'output-music' | 'generator-on' | 'mtc-reopen' | 'ltc-to-cable' | 'ltc-source-auto' | 'capture-start'
  | 'decksync-retry' | 'decksync-adapter-auto' | 'ess-listen-off' | 'ess-analyze-all' | 'arena-connect' | 'arena-live-on' | 'osc-incoming-view'
  | 'reveal-folder' | 'time-lyrics' | 'td-artnet-tc-on';

export const SHOW_ACTIONS: readonly ShowAction[] = ['save', 'save-as', 'relink', 'load-song', 'loop-off', 'listen-off', 'tempo-unity', 'learn-off',
  'midi-start', 'output-music', 'generator-on', 'mtc-reopen', 'ltc-to-cable', 'ltc-source-auto', 'capture-start',
  'decksync-retry', 'decksync-adapter-auto', 'ess-listen-off', 'ess-analyze-all', 'arena-connect', 'arena-live-on', 'osc-incoming-view',
  'reveal-folder', 'time-lyrics', 'td-artnet-tc-on'];

export interface ShowFix {
  /** the button, SHOUTED (LOOP OFF, OPEN SETTINGS › TIMECODE) */
  label: string;
  /** its hover help: what pressing it does */
  help: string;
  /** a view to bring forward — the same object the MCP `show` tool takes */
  show?: ShowTarget;
  /** an action run on the click (before `show` when both are set) */
  act?: ShowAction;
  /** `path`: the folder SHOW FOLDER (reveal-folder) shows in File Explorer */
  args?: { songId?: string; device?: { id?: string; name: string }; path?: string };
  /** set = the button is aria-disabled while the transport plays; the text is its data-help-disabled */
  disabledWhilePlaying?: string;
  /** an existing MCP write tool that does the same, e.g. 'timecode_out {"generator":true}' */
  mcp?: string;
  /**
   * BACKUP [0.43.0, X20]: set = this computer is STANDBY and the button is held — it keeps its label, does nothing, and
   * its hover says so; this is the fix as the check made it, back as it was once the computer is LIVE (gateShowFix)
   */
  standby?: ShowFix;
}

/** A song, route, port or engine a finding is about; its chip runs its own fix when it has one. */
export interface ShowSubject { id: string; label: string; songId?: string; routeId?: string; fix?: ShowFix }

export interface ShowItem {
  /** itemKey(id, severity, subjects): what ACKNOWLEDGE remembers */
  key: string;
  id: string;
  area: ShowArea;
  severity: ShowSeverity;
  title: string;
  detail: string;
  subjects: ShowSubject[];
  fix: ShowFix | null;
  also?: ShowFix;
  /** Date ms it was first seen */
  since: number;
  /** counted toward the verdict · being confirmed (pending) · acknowledged for tonight · a note (info) */
  state: 'counted' | 'checking' | 'acknowledged' | 'note';
  /** Date ms it counts at, for 'checking' */
  confirmAt?: number;
  /**
   * set = its check could not run this pass (the why of its NOT CHECKED line): this is the finding as last seen, kept as
   * it was until the check runs again and clears it, or stops applying — NOT CHECKED is never a pass
   */
  stale?: string;
}

/** A check that applies to this show but could not run now, and why. */
export interface ShowNotChecked { id: string; area: ShowArea; title: string; why: string; fix?: ShowFix }

export interface ShowReport {
  verdict: ShowVerdict;
  /** Date ms the run finished */
  checkedAt: number;
  /** the slower reads ran too (CHECK NOW, an MCP refresh, after a load) */
  deep: boolean;
  durationMs: number;
  items: ShowItem[];
  notChecked: ShowNotChecked[];
  /** one "Checked:" line per area, null = not in use */
  checked: { area: ShowArea; what: string | null }[];
  passed: number;
  notApplicable: number;
  /** the example routes of a new project left as they shipped (not judged) */
  factoryRoutes: number;
  app: string;
  platform: string;
  browser: boolean;
  /** the window was minimised during the run (live readings pause then) */
  hidden: boolean;
  show: string;
  /** this computer's readings behind the machine findings (machine health) [0.40.0]; absent when they could not be put together */
  machine?: MachineReport;
}

/** This computer's readings as SHOW CHECK's report (and get_show_check) gives them [0.40.0]: percents, bytes, ms; null where not read. */
export interface MachineReport {
  cpu: { now: number; last10s: number; lastMinute: number; peak: number; cores: number } | null;
  drives: { drive: string; kind: string; present: boolean; freeBytes: number; totalBytes: number; uses: string[] }[] | null;
  /** slowSec: how long of the streamed time StruKture drew under 10 frames a second — the engine's answers are not measured meanwhile */
  pauses: { windowSec: number; streamedSec: number; slowSec: number; count: number; longestMs: number; whileYouEdited: number; whileLoading: number; whileChecking: number; rateSkips: { destination: string; skipped: number }[] };
  host: { samples: number; medianMs: number; p95Ms: number; longestMs: number; timecodeSlowPct: number; oscInDropped: number };
  capture: { gaps: number; overflows: number; xruns: number; loadPct: number | null } | null;
  ltcOut: { loadPct: number | null; xruns: number } | null;
  essentia: { cpuPct: number; droppedSec: number } | null;
  busyWith: string[];
}

export interface ShowChip {
  /** null = checking for the first time */
  verdict: ShowVerdict | null;
  problems: number;
  warnings: number;
  acknowledged: number;
  notChecked: number;
  /** first 3 counted titles, problems first */
  top: string[];
}

interface State {
  report: ShowReport | null;
  /** null = no project: the chip is hidden */
  chip: ShowChip | null;
  running: boolean;
  /** ACKNOWLEDGE: item keys left for tonight (memory only — never saved) */
  acks: Record<string, true>;
  /** bumps with every published report (the panel) */
  reportRev: number;
  /** bumps with every chip change (the chip) */
  rev: number;
  /** BACKUP [0.43.0, X20]: this computer is STANDBY — the report's fixes that would change something are held (gateShowFix) */
  standby: boolean;
}

export const useShowCheck = create<State>(() => ({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0, standby: false }));

/** The chip before the first run of a project: SHOW · CHECKING… */
export const CHECKING_CHIP: ShowChip = { verdict: null, problems: 0, warnings: 0, acknowledged: 0, notChecked: 0, top: [] };

/** A finding's identity for ACKNOWLEDGE: the check, how bad, and what it is about — never its detail text. */
export function itemKey(id: string, severity: ShowSeverity, subjects: readonly Pick<ShowSubject, 'id'>[]): string {
  return `${id}|${severity}|${subjects.map((s) => s.id).sort().join(',')}`;
}

/**
 * Counted problems → NOT READY; else counted warnings → NEEDS ATTENTION; else OK. Notes, pending and acknowledged items
 * never move it. A counted item whose check could not run this pass (`stale`) still counts.
 */
export function verdictOf(items: readonly Pick<ShowItem, 'state' | 'severity'>[]): ShowVerdict {
  if (items.some((i) => i.state === 'counted' && i.severity === 'problem')) return 'NOT READY';
  if (items.some((i) => i.state === 'counted' && i.severity === 'warning')) return 'NEEDS ATTENTION';
  return 'OK';
}

const SEV_RANK: Record<ShowSeverity, number> = { problem: 0, warning: 1, info: 2 };

/** The chip a report shows: only fields that stay the same while nothing changes (no times, no live numbers). */
export function chipOf(report: ShowReport): ShowChip {
  const counted = report.items.filter((i) => i.state === 'counted' && i.severity !== 'info');
  const top = [...counted].sort((a, b) => SEV_RANK[a.severity] - SEV_RANK[b.severity]).slice(0, 3).map((i) => i.title);
  return {
    verdict: report.verdict,
    problems: counted.filter((i) => i.severity === 'problem').length,
    warnings: counted.filter((i) => i.severity === 'warning').length,
    acknowledged: report.items.filter((i) => i.state === 'acknowledged').length,
    notChecked: report.notChecked.length,
    top,
  };
}

export function chipSignature(chip: ShowChip | null): string {
  return JSON.stringify(chip);
}

/**
 * Items in the order the panel and get_show_check list them: areas with a problem first, then those with warnings
 * only, then notes only (AREA_ORDER inside each tier); in an area problems, warnings, notes, then by title.
 */
export function orderShowItems<T extends Pick<ShowItem, 'area' | 'severity' | 'title'>>(items: readonly T[]): T[] {
  const worst = new Map<ShowArea, number>();
  for (const i of items) worst.set(i.area, Math.min(worst.get(i.area) ?? 9, SEV_RANK[i.severity]));
  return [...items].sort((a, b) => (worst.get(a.area)! - worst.get(b.area)!) || (AREA_ORDER.indexOf(a.area) - AREA_ORDER.indexOf(b.area))
    || (SEV_RANK[a.severity] - SEV_RANK[b.severity]) || a.title.localeCompare(b.title));
}

// ---------- BACKUP: SHOW CHECK on a STANDBY only shows [0.43.0, X20] ----------

/** the one action that acts on a STANDBY: CONNECT to Arena (read-only — the STANDBY must be connected to arm at a takeover) */
export const STANDBY_FIX_ACTIONS: ReadonlySet<ShowAction> = new Set<ShowAction>(['arena-connect']);
/** a held fix's hover on a STANDBY */
export const STANDBY_FIX_HELP = 'STANDBY — this runs on the LIVE computer: press it there. On this computer SHOW CHECK only shows; the LIVE computer\'s change is copied here by itself.';

/**
 * A fix as a STANDBY (`standby` true) or a LIVE computer shows it. On a STANDBY a fix with an action — save, relink, the
 * transport, a device, a setting — is held: its label stays, it does nothing, its hover says it runs on the LIVE
 * computer, and the fix as the check made it waits in `standby`. A fix that only brings a view forward, and CONNECT to
 * Arena, act as everywhere. Off a STANDBY a held fix comes back as it was. The same object when nothing changes.
 */
export function gateShowFix(fix: ShowFix, standby: boolean): ShowFix {
  if (!standby) return fix.standby ?? fix;
  if (fix.standby || !fix.act || STANDBY_FIX_ACTIONS.has(fix.act)) return fix;
  return { label: fix.label, help: STANDBY_FIX_HELP, standby: fix };
}

function gateSubjects(list: readonly ShowSubject[], standby: boolean): ShowSubject[] {
  let moved = false;
  const out = list.map((s) => {
    if (!s.fix) return s;
    const fix = gateShowFix(s.fix, standby);
    if (fix === s.fix) return s;
    moved = true;
    return { ...s, fix };
  });
  return moved ? out : (list as ShowSubject[]);
}

/** Every fix of a report (the findings', their `also`, their subjects', the NOT CHECKED lines') gated for a STANDBY or not. */
export function gateShowReport(report: ShowReport, standby: boolean): ShowReport {
  let moved = false;
  const items = report.items.map((i) => {
    const fix = i.fix ? gateShowFix(i.fix, standby) : null;
    const also = i.also ? gateShowFix(i.also, standby) : undefined;
    const subjects = gateSubjects(i.subjects, standby);
    if (fix === i.fix && also === i.also && subjects === i.subjects) return i;
    moved = true;
    return { ...i, fix, subjects, ...(also ? { also } : {}) };
  });
  const notChecked = report.notChecked.map((n) => {
    const fix = n.fix ? gateShowFix(n.fix, standby) : undefined;
    if (fix === n.fix) return n;
    moved = true;
    return { ...n, fix };
  });
  return moved ? { ...report, items, notChecked } : report;
}

/**
 * The BACKUP role as SHOW CHECK shows it: true while this computer is STANDBY (or has not decided yet). The report
 * published is shown again, its fixes held or given back (reportRev + 1). The context reader keeps it in step with the
 * BACKUP store.
 */
export function setShowCheckStandby(standby: boolean): void {
  const s = useShowCheck.getState();
  if (s.standby === standby) return;
  useShowCheck.setState(s.report ? { standby, report: gateShowReport(s.report, standby), reportRev: s.reportRev + 1 } : { standby });
}

/**
 * Publish a run: the report always (reportRev + 1), its fixes held on a STANDBY; the chip only when its signature
 * changed (rev + 1). Returns whether it did.
 */
export function publishShowReport(report: ShowReport | null, chip: ShowChip | null): boolean {
  const s = useShowCheck.getState();
  const changed = chipSignature(chip) !== chipSignature(s.chip);
  const shown = report ? gateShowReport(report, s.standby) : null;
  useShowCheck.setState(changed
    ? { report: shown, chip: chip ? { ...chip, top: [...chip.top] } : null, reportRev: s.reportRev + 1, rev: s.rev + 1 }
    : { report: shown, reportRev: s.reportRev + 1 });
  return changed;
}

export function setShowCheckRunning(running: boolean): void {
  if (useShowCheck.getState().running !== running) useShowCheck.setState({ running });
}

export function setShowAcks(acks: Record<string, true>): void {
  useShowCheck.setState({ acks: { ...acks } });
}
