/**
 * SHOW CHECK over MCP [0.39.0]: get_show_check reads the verdict the top bar's SHOW chip shows and every finding, each
 * with its fix — a show target the `show` tool takes as it is, the button the operator presses in SHOW CHECK, and the MCP
 * write tool that does the same when there is one. A read: it never runs a fix (the buttons are the operator's); refresh
 * checks again now, the slower reads too. With FOLLOW THE MODEL the SHOW CHECK panel opens on a model's first read.
 */
import type { McpTool } from './mcp';
import type { ShowFix, ShowItem, ShowReport, ShowSeverity } from './showCheckStore';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const bool = (description: string) => ({ type: 'boolean', description });

/** A report older than this is checked again before it is read (the chain runs every 30 s). */
const STALE_MS = 35000;
/** A run that hangs must not hold the model: past this it gets the last report, its ageSec saying how old. */
const WAIT_MS = 8000;

const HINT = "pass an item's fix.show to the show tool to bring the fix into view; actions are buttons the operator presses in SHOW CHECK; refresh:true checks again now";

const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));

/**
 * A fix as a model reads it: the button, the view it brings forward, what the button does on the spot, the MCP tool that
 * does the same. On a STANDBY a held button says so and nothing else: it runs on the LIVE computer [0.43.0].
 */
const fixOut = (f: ShowFix) => (f.standby
  ? { label: f.label, standby: 'held — this computer is STANDBY: the button runs on the LIVE computer' }
  : { label: f.label, ...(f.show ? { show: f.show } : {}), ...(f.act ? { action: f.act } : {}), ...(f.mcp ? { mcp: f.mcp } : {}) });

async function settle<T>(p: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), WAIT_MS); })]);
  } finally { clearTimeout(timer); }
}

/**
 * The report as get_show_check answers: items counted, acknowledged and notes in the panel's order; what is being
 * confirmed apart; `backup` (get_backup_status without its readiness list) beside `machine` while BACKUP is on [0.43.0].
 */
function reportOut(r: ShowReport, order: (items: ShowItem[]) => ShowItem[], backup: Record<string, unknown> | null) {
  const now = Date.now();
  const pending = r.items.filter((i) => i.state === 'checking');
  const counted = (sev: ShowSeverity) => r.items.filter((i) => i.state === 'counted' && i.severity === sev).length;
  return {
    verdict: r.verdict, checkedAt: new Date(r.checkedAt).toISOString(), ageSec: secs(now - r.checkedAt), deep: r.deep, hidden: r.hidden,
    app: r.app, platform: r.platform, show: r.show,
    counts: {
      problem: counted('problem'), warning: counted('warning'), info: r.items.filter((i) => i.state === 'note').length, checking: pending.length,
      acknowledged: r.items.filter((i) => i.state === 'acknowledged').length, notChecked: r.notChecked.length, passed: r.passed, notApplicable: r.notApplicable,
    },
    items: order(r.items.filter((i) => i.state !== 'checking')).map((i) => ({
      id: i.id, key: i.key, area: i.area, severity: i.severity, title: i.title, detail: i.detail,
      subjects: i.subjects.map((s) => ({ label: s.label, ...(s.songId ? { songId: s.songId } : {}), ...(s.routeId ? { routeId: s.routeId } : {}) })),
      fix: i.fix ? fixOut(i.fix) : null, ...(i.also ? { also: fixOut(i.also) } : {}), acknowledged: i.state === 'acknowledged', sinceSec: secs(now - i.since),
      // its check could not run this time: the finding as last seen, still counted
      ...(i.stale ? { notCheckedNow: i.stale } : {}),
    })),
    checking: pending.map((i) => ({ id: i.id, title: i.title, confirmInSec: Math.max(0, Math.ceil(((i.confirmAt ?? now) - now) / 1000)) })),
    notChecked: r.notChecked.map(({ id, area, title, why }) => ({ id, area, title, why })),
    checked: r.checked.map(({ area, what }) => ({ area, what })),
    factoryRoutesNotJudged: r.factoryRoutes,
    // this computer's readings behind the machine findings [0.40.0]
    machine: r.machine ?? null,
    // the BACKUP pair, read now from the BACKUP store (the report's own BACKUP findings are in items) [0.43.0]
    ...(backup ? { backup } : {}),
    hint: HINT,
  };
}

/** get_backup_status's answer without the readiness list, while BACKUP is on (null when off or outside the desktop app). */
async function backupNow(): Promise<Record<string, unknown> | null> {
  try {
    const { backupForMcp } = await import('./mcpBackup');
    const b = await backupForMcp({ readiness: false });
    return b.on === true ? b : null;
  } catch { return null; }
}

export const SHOW_CHECK_TOOLS: McpTool[] = [
  {
    name: 'get_show_check',
    description: 'SHOW CHECK — is the show ready? The verdict the top bar shows (OK / NEEDS ATTENTION / NOT READY) and every finding: its area, how bad it is (problem / warning / info), what goes wrong on stage, its songs, routes or engines, and its fix — a show target you can pass to the show tool, the button the operator presses, and the MCP write tool that does the same when there is one. Read-only: it never changes the show. refresh: true checks again now (the slower reads too); otherwise you get the last result, re-checked when it is older than 35 s. notChecked lists what could not be judged now, and why; an item with notCheckedNow is a finding whose check could not run this time — it still counts, as last seen. machine holds this computer\'s readings behind the machine findings: CPU in percent (now, the last 10 s, the last minute, the busiest second), the drives the show writes to with their free bytes, StruKture\'s pauses (and how many came from your edits, a song loading or SHOW CHECK itself) and the engine\'s answer times over the last minute the window was visible — with the share of timecode answers slower than the 60 ms timecode out\'s drift correction needs — the capture\'s gaps, LTC out\'s and ESSENTIA\'s load, and the heavy jobs running — null where it could not be read. With BACKUP on, the BACKUP area leads (which computer is LIVE, whether the other would take over) and backup holds the pair as get_backup_status reads it, without its readiness list; on a STANDBY a fix whose button would change something says standby: it runs on the LIVE computer.',
    inputSchema: obj({ refresh: bool('check again now, including the slower reads') }),
    run: async (a) => {
      for (const k of Object.keys(a)) if (k !== 'refresh') throw new Error(`unknown argument: ${k}`);
      if (a.refresh !== undefined && typeof a.refresh !== 'boolean') throw new Error('refresh must be true or false');
      const m = await import('./showCheck');
      const { orderShowItems } = await import('./showCheckStore');
      let report = m.lastShowReport();
      // a deep run, but no device-label unlock (that is the operator's CHECK NOW); never a finished run's report — with a
      // run in flight it joins the one queued after it, which reads the show as it is now
      if (a.refresh === true) report = (await settle(m.runShowCheck({ reason: 'mcp', deep: true, operator: false }))) ?? m.lastShowReport();
      else if (!report || Date.now() - report.checkedAt > STALE_MS) report = (await settle(m.runShowCheck({ reason: 'mcp' }))) ?? m.lastShowReport();
      if (!report) {
        const { useProject } = await import('./projectStore');
        if (!useProject.getState().started) return { verdict: 'NO SHOW', note: 'create or open a project first' };
        throw new Error('the show is still opening — SHOW CHECK judges it once it is open; call again in a moment');
      }
      return reportOut(report, orderShowItems, await backupNow());
    },
  },
];
