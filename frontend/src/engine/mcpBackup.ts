/**
 * BACKUP over MCP [0.43.0] (§4.1) — get_backup_status: a model reads the BACKUP pair; it can never TAKE OVER, RECLAIM,
 * switch BACKUP on or off, pick its network or port, or read the token — those are the operator's (Settings › BACKUP).
 * On a STANDBY every model write is refused (mcp.ts). With FOLLOW THE MODEL a model's first read opens Settings › BACKUP.
 *
 * The answer is the BACKUP store as backupNative last heard it from the host (the status poll keeps it fresh while
 * BACKUP is on): never the token (only its last four characters), never an address; the other computer's name only in
 * `other.host` — the readiness lines say "the other computer" / "the LIVE computer" where Settings names it.
 */
import type { McpTool } from './mcp';
import { obj, only } from './mcpArgs';
import { buildReadiness, useBackup, type BackupView } from './backupStore';
import { unrealTokenHint } from './backupProtocol';

const iso = (ms: number | null | undefined): string | null => (typeof ms === 'number' && Number.isFinite(ms) && ms > 0 ? new Date(ms).toISOString() : null);
const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));

/** The readiness list (§3.6) with the other computer unnamed: the words Settings › BACKUP shows, "the other computer" for its name. */
function readinessOut(v: BackupView, nowMs: number): { key: string; tone: string; text: string }[] {
  const items = buildReadiness({ ...v, peer: v.peer ? { ...v.peer, host: '' } : null }, nowMs);
  return items.map(({ key, tone, text }) => ({ key, tone, text }));
}

/**
 * What get_backup_status answers for a view (BACKUP on); `readiness: false` leaves the readiness list out (get_show_check
 * carries the rest beside `machine`). `copy` is the STANDBY's copy, whichever computer reads it — `by` says which.
 */
export function backupStatusForMcp(v: BackupView, nowMs = Date.now(), opts: { readiness?: boolean } = {}): Record<string, unknown> {
  const st = v.status;
  const p = st?.peer ?? null;
  const live = v.role === 'live';
  const r = live ? p?.readiness ?? null : v.ownReadiness;
  const copy = st && (live ? p && p.role !== 'live' && (p.paired || p.heard) : v.role === 'standby')
    ? {
      by: live ? 'the other computer' : 'this computer',
      sameShow: !!st.mirror?.showId && !!r && r.showId === st.mirror.showId && !r.waitingFull,
      revisionLive: st.mirror?.rev ?? 0,
      revisionCopied: live ? r?.appliedRev ?? null : st.mirror?.appliedRev ?? 0,
      songsReady: r?.songsReady ?? null, songs: r?.songs ?? null,
      bytesToGo: r?.files.bytesLeft ?? st.files?.bytesLeft ?? 0,
      analysisDiffers: r?.analysisDiffers.length ?? 0,
    }
    : null;
  const out: Record<string, unknown> = {
    on: true,
    thisComputer: {
      designation: v.designation, role: v.role, term: st?.term ?? Math.floor(v.epoch / 2), armed: v.armed,
      armedForSec: v.armed && st?.armedSinceMs ? secs(nowMs - st.armedSinceMs) : null, inSync: v.inSync,
      watch: v.watch, veto: v.veto, standbyAudio: st?.standbyAudio ?? 'silent', pageHz: Math.round(v.local.pageHz),
      held: { osc: v.held.osc, dmx: v.held.dmx, timecode: v.held.timecode, midi: v.held.midi },
      tokenHint: st?.token ? unrealTokenHint(st.token) : '',
    },
    other: p && (p.heard || p.paired)
      ? {
        host: p.host, designation: p.designation, role: p.role, version: p.version, build: p.build, heardAgoMs: p.heardAgoMs,
        paths: (p.paths ?? []).length, pageHz: Math.round(p.pageHz), armed: p.armed, inSync: p.inSync,
      }
      : null,
    copy,
    versions: v.compat,
    lastTakeover: st?.lastTakeover ? { at: iso(st.lastTakeover.atWallMs), cause: st.lastTakeover.cause } : null,
    lastReclaim: st?.lastReclaim ? { at: iso(st.lastReclaim.atWallMs), by: st.lastReclaim.by } : null,
  };
  if (opts.readiness !== false) out.readiness = readinessOut(v, nowMs);
  return out;
}

/** BACKUP as a read answers it: off, outside the desktop app, or the pair. */
export async function backupForMcp(opts: { readiness?: boolean } = {}): Promise<Record<string, unknown>> {
  const { isNative, hasNativeFunction } = await import('@/bridge/juce');
  if (!isNative() || !hasNativeFunction('backupStatus')) return { on: false, native: false };
  const v = useBackup.getState();
  if (!v.enabled || (v.status && !v.status.enabled)) return { on: false };
  return backupStatusForMcp(v, Date.now(), opts);
}

export const BACKUP_TOOLS: McpTool[] = [
  {
    name: 'get_backup_status',
    description: 'BACKUP STRUKTURE — the two computers that run this show: which one is LIVE (it sends every output) and which stands by (STANDBY: it copies the show, follows the transport with every output held silent, and takes over when the LIVE one goes quiet for about 3 s; it never hands the show back by itself). thisComputer: its designation (MAIN or BACKUP, fixed), its role (live, standby, boot = finding the other computer, ambiguous = cannot tell who is LIVE), its term, whether it is ARMED (it takes over by itself) and for how long, in step, the watch (ok, late, quiet, due, vetoed, unarmed, handover) and a veto, STANDBY AUDIO, its page rate, what its held outputs kept back, the last four characters of the pair token. other: the other computer as this one hears it (its name, designation, role, version and build, when it was last heard, how many network paths, its page rate, armed). copy: the STANDBY\'s copy of the show (by says on which computer) — the LIVE revision and the one copied, songs ready, bytes still to copy, songs whose own analysis differs. versions: same, warn (another release or build with the same data formats: copied and armed, with a warning) or refused (other data formats: nothing copied, never takes over). lastTakeover, lastReclaim, and readiness: the list Settings › BACKUP shows. A read: it changes nothing. A model can never TAKE OVER, RECLAIM, switch BACKUP on or off, pick its network or port, or read the token — those are the operator\'s (Settings › BACKUP). With BACKUP on, only the LIVE computer takes writes: on a STANDBY every write tool is refused. {"on": false} when BACKUP is off on this computer; {"on": false, "native": false} outside the desktop app.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      return backupForMcp();
    },
  },
];
