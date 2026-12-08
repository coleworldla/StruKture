/**
 * SHOW CHECK › this computer [0.40.0] — the drives the show writes to, the limits and words the machine checks share
 * (sys-disk-low in PROJECT, sys-cpu-high in PLAYBACK, sys-ui-stall, sys-ui-slow and sys-host-slow in OUTPUTS, sys-capture-glitch,
 * sys-audio-load and ess-cpu-high in DECKS & LIVE) and the report's machine block. Pure: the context reader asks the host
 * for each row's drive (fsVolumes) and this file turns the answers into one ShowVolume per drive. Area-file import rule:
 * only @/time/smpte, ../tcFollow, ../oscHost and siblings — so a local dirnameOf, not @/persist/fs.
 */
import type { MachineReport, ShowFix } from '../showCheckStore';
import type { DiskRole, ShowCtx, ShowVolume } from './types';
import { nameList } from './util';

// ---------- the limits ----------

/** below this a drive is full: a save can fail, and the system itself slows down */
export const DISK_FULL_BYTES = 2 * 1024 ** 3;
/** below this a drive is almost full: a song's stems take a few hundred MB */
export const DISK_LOW_BYTES = 10 * 1024 ** 3;
/** the processors over the last minute: a warning from here, a problem from CPU_PROBLEM while the show streams */
export const CPU_WARN = 0.85;
/** the processors over the last 10 s: a spike */
export const CPU_SPIKE = 0.95;
export const CPU_PROBLEM = 0.95;
/** the load is judged once this much of it was read */
export const CPU_MIN_SECONDS = 5;
/** a frame gap this long is a pause (= engine/machineHealth.ts PAUSE_MS; not imported: area files stay pure) */
export const PAUSE_MS = 250;
/** StruKture's pauses in a minute: a warning from this many, or from one this long */
export const PAUSE_WARN_COUNT = 3;
export const PAUSE_WARN_MS = 500;
/** a problem: two pauses of a second or more within PAUSE_PATTERN_MS, or this many, while the transport plays */
export const PAUSE_PROBLEM_MS = 1000;
export const PAUSE_PROBLEM_COUNT = 10;
export const PAUSE_PATTERN_MS = 30000;
/** a warning: StruKture drew under 10 frames a second (slow frames, no pause) for this share of the time the show streamed, judged after HOST_MIN_STREAMED_MS */
export const SLOW_WARN_SHARE = 0.5;
/** the engine's answer times: judged from this many samples, after this long of streaming */
export const HOST_MIN_SAMPLES = 20;
export const HOST_WARN_P95 = 150;
export const HOST_WARN_MAX = 1000;
export const HOST_PROBLEM_P95 = 400;
export const HOST_PROBLEM_MAX = 2000;
export const HOST_MIN_STREAMED_MS = 10000;
/** the capture's lost audio in a minute (gaps + frames dropped + buffers lost) */
export const CAPTURE_WARN = 2;
export const CAPTURE_PROBLEM = 5;
/** an audio engine's share of its time slot */
export const LOAD_WARN = 0.7;
export const LOAD_PROBLEM = 0.9;
/** LTC OUT's broken buffers in a minute: a problem from this many while it sends */
export const LTC_XRUN_PROBLEM = 3;
/** ESSENTIA LISTEN's share of real time (%): near its limit, behind */
export const ESS_WARN_PCT = 80;
export const ESS_BEHIND_PCT = 100;

/** the USER GUIDE anchor of Machine health (inside SHOW CHECK's section) */
export const MACHINE_GUIDE = 'machine-health';
export const MACHINE_FIX_GUIDE: ShowFix = {
  label: 'GUIDE', show: { guide: MACHINE_GUIDE },
  help: 'Open the USER GUIDE at Machine health: what SHOW CHECK watches on this computer, the limits it uses and what to close before doors.',
};

// ---------- words ----------

/** "400 GB" · "8.5 GB" · "730 MB" — GB of 1024³ bytes on Windows as File Explorer counts them, of 10⁹ on a Mac as Finder does */
export function fmtBytes(n: number, mac: boolean): string {
  const gb = mac ? 1e9 : 1024 ** 3;
  const g = n / gb;
  if (g >= 100) return `${Math.round(g)} GB`;
  if (g >= 1) return `${g.toFixed(1)} GB`;
  return `${Math.round(n / (mac ? 1e6 : 1024 ** 2))} MB`;
}

/** "5 ms" · "340 ms" · "1.2 s" */
export function fmtMs(ms: number): string {
  if (ms < 10) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 1000) return `${Math.round(ms / 10) * 10} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/** a fraction as a whole percent */
export const pct = (f: number): number => Math.round(f * 100);

/** "C: (Windows)" · "\\server\share" · "Stick" — Windows: the root without its trailing \ and the label; a Mac: the label, or the root */
export function driveName(v: Pick<ShowVolume, 'root' | 'label'>, mac: boolean, withLabel = true): string {
  if (mac) return v.label.trim() || v.root;
  const root = v.root.replace(/[\\/]+$/, '') || v.root;
  return withLabel && v.label.trim() ? `${root} (${v.label.trim()})` : root;
}

export const explorer = (mac: boolean): string => (mac ? 'Finder' : 'File Explorer');
export const osName = (mac: boolean): string => (mac ? 'macOS' : 'Windows');

/** The heavy jobs StruKture runs now, in words, in this order, at most 4. Song names in straight quotes. */
export function heavyJobs(o: { stems: readonly string[]; lyrics: boolean; stemEngine: boolean; essBatch: boolean; essSong: string; importing: boolean }): string[] {
  const out: string[] = [];
  if (o.stems.length) out.push(`separating ${nameList(o.stems.map((n) => `"${n}"`))} into stems`);
  if (o.lyrics) out.push('transcribing lyrics');
  if (o.stemEngine) out.push('setting up the stem engine');
  if (o.essBatch) out.push('analysing the set list in ESSENTIA');
  if (o.essSong) out.push(`analysing "${o.essSong}" in ESSENTIA`);
  if (o.importing) out.push('importing songs');
  return out.slice(0, 4);
}

/** " StruKture itself is separating "A" into stems right now." — '' with no heavy job */
export const heavySentence = (c: ShowCtx): string => (c.machine.heavy.length ? ` StruKture itself is ${nameList(c.machine.heavy, 3)} right now.` : '');

/** Something sends now or would when the show runs: user routes, a TRANSPORT app that is sent to, the realtime lanes, FOLLOW. */
export function outputsInUse(c: ShowCtx): boolean {
  return c.routes.userOn.length > 0 || c.routes.apps.some((a) => a.on && !a.chase) || (!!c.S.natOsc && !!c.routes.fallbackDest) || c.tc.autoChase;
}

/** the volume of the "Checked:" line: the first present one with the home on it, else the show's file */
export function checkedVolume(c: ShowCtx): ShowVolume | null {
  const vols = c.needs.disk?.volumes ?? [];
  return vols.find((v) => v.present && v.roles.includes('home')) ?? vols.find((v) => v.present && v.roles.includes('project')) ?? null;
}

/** the pauses of the window by what they overlapped */
export function pauseCauses(c: ShowCtx): { edit: number; load: number; check: number } {
  const ps = c.machine.pauses;
  return { edit: ps.filter((p) => p.cause === 'edit').length, load: ps.filter((p) => p.cause === 'load').length, check: ps.filter((p) => p.cause === 'check').length };
}

/**
 * This computer's readings as SHOW CHECK's report gives them (get_show_check's `machine`): percents, bytes and ms, null
 * where they were not read — the load and the drives without the host's answer, the capture while it does not run,
 * LTC out while it does not go through StruKture's audio engine, ESSENTIA while LISTEN is not running.
 */
export function machineReport(c: ShowCtx): MachineReport {
  const m = c.machine;
  const load = c.needs.load;
  const causes = pauseCauses(c);
  const cap = m.capture;
  return {
    cpu: load ? { now: pct(load.now), last10s: pct(load.avg10), lastMinute: pct(load.avg60), peak: pct(load.peak60), cores: load.cores } : null,
    drives: c.needs.disk ? c.needs.disk.volumes.map((v) => ({ drive: driveName(v, c.mac), kind: v.kind, present: v.present, freeBytes: v.freeBytes, totalBytes: v.totalBytes, uses: [...v.roles] })) : null,
    pauses: {
      windowSec: Math.round(m.windowMs / 1000), streamedSec: Math.round(m.streamedMs / 1000), slowSec: Math.round(m.slowMs / 1000), count: m.pauses.length, longestMs: Math.round(m.longestMs),
      whileYouEdited: causes.edit, whileLoading: causes.load, whileChecking: causes.check,
      rateSkips: m.rateSkips.map((r) => ({ destination: r.dest, skipped: r.skipped })),
    },
    host: { samples: m.host.samples, medianMs: Math.round(m.host.medianMs), p95Ms: Math.round(m.host.p95Ms), longestMs: Math.round(m.host.maxMs), timecodeSlowPct: pct(m.host.tcSlowShare), oscInDropped: m.oscInDropped },
    capture: c.decks.capture.capturing ? { gaps: cap.gaps, overflows: cap.overflows, xruns: cap.xruns, loadPct: cap.load < 0 ? null : pct(cap.load) } : null,
    ltcOut: c.tc.nltc && !!c.S.tcOutOn ? { loadPct: m.ltcOut.load < 0 ? null : pct(m.ltcOut.load), xruns: m.ltcOut.xruns } : null,
    essentia: c.es.listen && c.decks.ess.enabled ? { cpuPct: Math.round(c.decks.ess.cpu), droppedSec: Math.round(m.essDroppedSec * 10) / 10 } : null,
    busyWith: [...m.heavy],
  };
}

// ---------- the drives ----------

/** One path whose drive the host is asked for: a folder (the project row asks the .struk's folder; `file` is the .struk itself). */
export interface DiskRow { role: DiskRole; path: string; file?: string }

const MAX_ROWS = 16;
const KINDS: readonly ShowVolume['kind'][] = ['fixed', 'removable', 'network', 'optical', 'unknown'];

/** the folder of a path, either separator: 'C:\Shows\A.struk' → 'C:\Shows' · 'C:\A.struk' → 'C:\' · '/A.struk' → '/' · 'A.struk' → '' */
export function dirnameOf(path: string): string {
  const i = Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/'));
  if (i < 0) return '';
  const head = path.slice(0, i);
  // a drive or filesystem root keeps its separator
  if (head === '' || /^[A-Za-z]:$/.test(head)) return path.slice(0, i + 1);
  return head;
}

/** The rows to ask: the StruKture home, the show's folder, the system's own files — empty paths left out; ≤ 16. */
export function diskRows(o: { home: string; projectPath: string; system: string }): DiskRow[] {
  const rows: DiskRow[] = [];
  const home = o.home.trim();
  if (home) rows.push({ role: 'home', path: home });
  const project = o.projectPath.trim();
  const projectDir = project ? dirnameOf(project) : '';
  if (projectDir) rows.push({ role: 'project', path: projectDir, file: project });
  const system = o.system.trim();
  if (system) rows.push({ role: 'system', path: system });
  return rows.slice(0, MAX_ROWS);
}

interface Answer { root: string; label: string; kind: ShowVolume['kind']; present: boolean; freeBytes: number; totalBytes: number }

/** one fsVolumes answer as plain data; null for a bad one (not an object, no root) */
function answerOf(v: unknown): Answer | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.root !== 'string' || !o.root.trim()) return null;
  const bytes = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0);
  return {
    root: o.root, label: typeof o.label === 'string' ? o.label : '', kind: KINDS.includes(o.kind as ShowVolume['kind']) ? (o.kind as ShowVolume['kind']) : 'unknown',
    present: o.present === true, freeBytes: bytes(o.freeBytes), totalBytes: bytes(o.totalBytes),
  };
}

/**
 * The host's answers (fsVolumes' `volumes`, in the order asked) paired with the rows by index, grouped by drive root
 * (case-insensitive), their roles and paths merged — paths.project is the .struk itself — in the order first seen. A
 * bad answer is skipped, and so is a row with no answer (a short list). An answer for a drive that is not connected is
 * never merged with a present one of the same root (the root of a path on a drive that is gone may be the one it would
 * fall back to — the system disk on a Mac): it stands as its own volume, not present.
 */
export function groupVolumes(rows: readonly DiskRow[], answers: unknown): ShowVolume[] {
  const list = Array.isArray(answers) ? answers : [];
  const byRoot = new Map<string, ShowVolume>();
  const n = Math.min(rows.length, list.length);
  for (let i = 0; i < n; i++) {
    const a = answerOf(list[i]);
    if (!a) continue;
    const row = rows[i];
    const key = `${a.root.toLowerCase()}${a.present ? '' : '|gone'}`;
    let v = byRoot.get(key);
    if (!v) {
      v = { root: a.root, label: a.label, kind: a.kind, present: a.present, freeBytes: a.freeBytes, totalBytes: a.totalBytes, roles: [], paths: {} };
      byRoot.set(key, v);
    }
    if (!v.roles.includes(row.role)) v.roles.push(row.role);
    if (v.paths[row.role] === undefined) v.paths[row.role] = row.file ?? row.path;
  }
  return [...byRoot.values()];
}
