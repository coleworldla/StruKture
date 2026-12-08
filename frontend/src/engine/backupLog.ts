/**
 * BACKUP STRUKTURE [0.43.0] — the LOG line of each native event (§4.3). Native composes no user text: it posts an event
 * with a `code` and its fields, and this maps it to exactly one line under `backup` — never level `error`, never one a
 * packet; `once` names a lasting state (logOnce) whose line shows once until the state is over. The page's own events
 * (slip-reverted, deck-hold, tc-self, analysis-applied, midi-suspect, side-copy, second-folder) take the same words.
 *
 * `<host>` is the other computer's sanitized name from the authenticated session — the event's own (fromHost, byHost,
 * host) when it carries one, else the context's ("the other computer" with no session). It may appear in the LOG, never
 * an address. An event that ends a lasting state (the other computer heard again, a takeover, BACKUP switched on or off)
 * lets that state's line show again the next time it happens (clearLogOnce). The veto and not-armed clauses are SHOW
 * CHECK's own (showChecks/backup.ts, pure), so the LOG and SHOW CHECK say the same.
 *
 * The fields each code reads — the native peer's names (docs/BACKUP_PROTOCOL.md §15); every one optional, a line never
 * fails on a field left out:
 *   enabled {designation, live} · designation-auto / refused-designation {designation} · boot-live {why} ·
 *   listen-failed {listenCode, reason, port, adapter} ·
 *   public-network {adapter} · found {host, designation} · paired {host, designation, role, version, build, paths} ·
 *   lockout {seconds} · refused-network {why} · compat-refused / compat-warn {why, version, build, sch: the other
 *   computer's; mine, mineBuild, mineSch: this one's} · boot-ambiguous {why} ·
 *   copying {songs, projectBytes, toCopy, bytesToCopy} · in-sync {rev, armInMs} · disarmed {why} ·
 *   peer-quiet {quietMs, limitMs, armed, veto} · peer-back {afterMs} · took-over {cause, fromHost, quietMs, atWallMs} ·
 *   took-over-not-ready {title: backupNative names the event's songId} · taken-over {byHost, atWallMs} ·
 *   not-taking-over {why: a veto, or 'unarmed'} · handover-done {side, atWallMs} · forced {problem} ·
 *   handover-failed {why: 'no-ack' | 'refused', reason} · show-changed {name} · side-copy {file} · second-folder {title} ·
 *   dmx-zero {universes} · deck-hold {player} · tc-self {eng | slot} · analysis-applied {title} · midi-suspect {ms} ·
 *   page-slow {hz} · rejected {n, why}
 */
import { clearLogOnce } from '@/log/log';
import { backupNotArmedWords, backupVetoWords } from './showChecks/backup';
import type { BackupDesignation, InboxEvent } from './backupProtocol';

export { backupNotArmedWords, backupVetoWords };

/** what the line needs beyond the event: the other computer's name ("the other computer" with no session) and this computer's designation */
export interface BackupLogContext { host: string; designation: BackupDesignation }

export interface BackupLogLine { level: 'info' | 'warn'; msg: string; once?: string }

type Ev = Pick<InboxEvent, 'code' | 'level'> & Record<string, unknown>;

/** the logOnce keys of the lasting states (§4.3: public-network, peer-quiet, page-slow) */
const ONCE = { quiet: 'backup:peer-quiet', slow: 'backup:page-slow', publicNet: 'backup:public-network' } as const;
/** the events that end a lasting state: its line shows again the next time */
const ENDS: Record<string, readonly string[]> = {
  'peer-back': [ONCE.quiet], 'took-over': [ONCE.quiet, ONCE.slow], 'not-taking-over': [ONCE.quiet], 'taken-over': [ONCE.slow],
  'handover-done': [ONCE.quiet, ONCE.slow], paired: [ONCE.quiet], standby: [ONCE.quiet],
  enabled: [ONCE.quiet, ONCE.slow, ONCE.publicNet], disabled: [ONCE.quiet, ONCE.slow, ONCE.publicNet],
};

// ---------- words ----------

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
/** a computer's name as the LOG shows it: printable, at most 40 characters */
const clean = (s: string): string => s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 40);
/** the host's own short sentence (a reason it gives): printable, at most 160 characters */
const sentence = (s: string): string => s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160);
/** the other computer: the event's own name for it, else the context's */
const hostOf = (ev: Ev, ctx: BackupLogContext, ...keys: string[]): string => {
  for (const k of [...keys, 'host']) { const h = clean(str(ev[k])); if (h) return h; }
  return clean(ctx.host) || 'the other computer';
};
const designationOf = (v: unknown, fallback: BackupDesignation): BackupDesignation => (v === 'MAIN' || v === 'BACKUP' ? v : fallback);
const otherDesignation = (d: BackupDesignation): BackupDesignation => (d === 'MAIN' ? 'BACKUP' : 'MAIN');
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** 1.0 s · 2.1 s */
const secs = (ms: number | null, fallback: string): string => (ms === null ? fallback : `${(Math.max(0, ms) / 1000).toFixed(1)} s`);
const pad = (n: number) => String(n).padStart(2, '0');
/** this computer's clock time of a wall ms: 21:14:07 */
export function backupClockTime(atWallMs: number): string {
  const d = new Date(atWallMs);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
const timeOf = (ev: Ev): string => backupClockTime(num(ev.atWallMs) ?? Date.now());
/** 4.9 MB · 712 MB · 1.2 GB */
function size(bytes: number): string {
  if (!(bytes > 0)) return '0 MB';
  const mb = bytes / 1048576;
  if (mb < 1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (mb < 10) return `${mb.toFixed(1)} MB`;
  if (mb < 1024) return `${Math.round(mb)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}
/** "0.43.0 build 160" with what is known of it */
const versionWords = (version: string, build: string): string => [version, build && `build ${build}`].filter(Boolean).join(' ') || 'an unknown version';
/** RECLAIM on the designated MAIN, TAKE OVER on the BACKUP (§3.4) */
const actionOf = (d: BackupDesignation): string => (d === 'MAIN' ? 'RECLAIM' : 'TAKE OVER');
const basename = (p: string): string => p.split(/[\\/]/).pop() || p;

/** why BACKUP could not listen (the host's listenCode) */
function listenWords(ev: Ev): string {
  const port = num(ev.port);
  const reason = sentence(str(ev.reason));
  switch (str(ev.listenCode)) {
    case 'port-in-use': return port !== null ? `port ${port} is taken by another program` : reason || 'its port is taken by another program';
    case 'no-interface': return 'no wired network is up on this computer';
    case 'interface-missing': {
      const a = clean(str(ev.adapter));
      return a || !reason ? `the network adapter it is set to${a ? ` (${a})` : ''} is not on this computer` : reason;
    }
    default: return reason || 'it could not open its ports';
  }
}

/** a TAKE OVER ANYWAY's problem, as the second click named it */
function problemWords(p: string, host: string): string {
  switch (p) {
    case 'not-in-sync': case 'behind': return 'not in step';
    case 'copying': return 'songs still copying';
    case 'transport': return 'the transport is off';
    case 'versions': return 'different versions';
    case 'show': return 'different shows';
    case 'never-armed': return 'never armed';
    case 'no-session': case 'unreachable': return `${host} cannot be reached`;
    case 'nobody-live': return 'nobody is LIVE';
    default: return p ? p.replace(/-/g, ' ') : 'by hand';
  }
}

/** why the other computer refused a hand-over (its answer's code) */
function refusalWords(r: string): string {
  switch (r) {
    case 'clock': return 'the two clocks disagree';
    case 'show': return 'it holds another show';
    case 'pending': case 'busy': return 'a hand-over is already under way';
    case 'switching': return 'it is switching songs';
    case 'not-live': return 'it is not LIVE';
    case 'epoch': return 'it knows a newer term';
    default: return r ? r.replace(/-/g, ' ') : 'no reason given';
  }
}

const REJECTED: Record<string, string> = { mac: 'wrong MAC', replay: 'replayed', session: 'wrong session', size: 'too large', json: 'not JSON' };

// ---------- the lines ----------

/**
 * The LOG line of one BACKUP event; null for an event that is not one (no code). The level is the table's (§4.3) — an
 * unknown code keeps the event's own, `warn` or `info`, never `error`.
 */
export function backupLogLine(ev: Ev, ctx: BackupLogContext): BackupLogLine | null {
  if (!ev || typeof ev.code !== 'string' || !ev.code) return null;
  for (const key of ENDS[ev.code] ?? []) clearLogOnce(key);
  const info = (msg: string): BackupLogLine => ({ level: 'info', msg });
  const warn = (msg: string, once?: string): BackupLogLine => (once ? { level: 'warn', msg, once } : { level: 'warn', msg });
  const me = designationOf(ev.thisDesignation, ctx.designation);
  const host = hostOf(ev, ctx);
  switch (ev.code) {
    case 'enabled': {
      // `live`: switched on while it sent the show, it stays LIVE with nothing held
      const d = designationOf(ev.designation, me);
      if (ev.live === true) return info(`BACKUP on — this computer (${d}) stays LIVE: it was sending the show — nothing is held`);
      return d === 'MAIN'
        ? info('BACKUP on — this computer is the MAIN · outputs held until the BACKUP is heard or 5 s pass')
        : info('BACKUP on — this computer is the BACKUP · STANDBY, outputs held');
    }
    case 'disabled': return info('BACKUP off — this computer\'s outputs are its own again');
    case 'designation-auto':
      return designationOf(ev.designation, 'BACKUP') === 'BACKUP'
        ? info('BACKUP — this computer is set to BACKUP (a MAIN was found on the network)')
        : info('BACKUP — this computer is set to MAIN (no MAIN was heard on the network)');
    case 'listen-failed': return warn(`BACKUP is not listening — ${listenWords(ev)}`);
    case 'public-network': {
      const a = clean(str(ev.adapter)) || 'this computer\'s network';
      return warn(`BACKUP — Windows files ${a} as Public: make it Private, or allow StruKture on public networks`, ONCE.publicNet);
    }
    case 'found': return info(`BACKUP — found ${host} (${designationOf(ev.designation, otherDesignation(me))}) on the show network`);
    case 'paired': {
      const d = designationOf(ev.designation, otherDesignation(me));
      const role = str(ev.role).toUpperCase();
      const paths = num(ev.paths);
      const v = str(ev.version), b = str(ev.build);
      return info(`BACKUP — paired with ${host} (${d}${role ? ` · ${role}` : ''})${v || b ? `, StruKture ${versionWords(v, b)}` : ''}${paths ? `, over ${plural(paths, 'path')}` : ''}`);
    }
    case 'refused-token': return warn(`BACKUP — ${host} is not paired: the tokens differ — set the same token on both computers (Settings › BACKUP)`);
    case 'lockout': return warn(`BACKUP — the other computer's pairing failed ${num(ev.failures) ?? 5} times: it waits ${Math.round(num(ev.seconds) ?? num(ev.waitSec) ?? 60)} s`);
    case 'refused-network':
      return str(ev.why) === 'auth-network'
        ? warn(`BACKUP — ${host} takes this computer only from its own show network — put both on one network, or tick Allow routed computers (Settings › BACKUP)`)
        : warn(`BACKUP — ${host} refused the pairing${str(ev.why) ? ` (${str(ev.why).replace(/-/g, ' ')})` : ''} — check Settings › BACKUP on both computers`);
    case 'refused-busy': return warn(`BACKUP — ${host} already has a backup: only one pair works`);
    case 'refused-designation': return warn(`BACKUP — two computers are set to ${designationOf(ev.designation, me)} — set one of them to the other (Settings › BACKUP)`);
    case 'compat-refused': {
      // the host's fields: version / build / sch are the other computer's, mine / mineBuild / mineSch this one's
      const sch = num(ev.sch);
      const there = [str(ev.version), sch !== null && sch !== num(ev.mineSch) ? `(schema ${sch})` : str(ev.build) && `(build ${str(ev.build)})`].filter(Boolean).join(' ');
      const here = [str(ev.mine), str(ev.mineBuild) && `(build ${str(ev.mineBuild)})`].filter(Boolean).join(' ');
      const what = here && there ? `this computer ${here}, ${host} ${there}` : `${host} runs another StruKture${str(ev.why) === 'proto' ? ' (another BACKUP protocol)' : ''}`;
      return warn(`BACKUP — versions differ: ${what} — nothing is copied and this computer never takes over by itself`);
    }
    case 'compat-warn': {
      const there = str(ev.version), here = str(ev.mine);
      return info(`BACKUP — ${host} runs StruKture ${versionWords(there, str(ev.build))}, this computer ${there && here && there !== here ? versionWords(here, str(ev.mineBuild)) : `build ${str(ev.mineBuild) || '?'}`} — the show is copied; install one build on both`);
    }
    case 'boot-live': {
      // the boot decision's `why`: "live: the BACKUP stands by" (the usual start) or "live: no BACKUP heard"
      const why = sentence(str(ev.why).replace(/^live:\s*/, ''));
      return info(`BACKUP — this computer is LIVE (${why && why !== 'no BACKUP heard' ? why : 'no BACKUP heard within 5 s'})`);
    }
    case 'boot-ambiguous':
      return str(ev.why) === 'corrupt'
        ? warn('BACKUP — this computer stays STANDBY: its BACKUP settings file could not be read — SET TOKEN or ↻ NEW TOKEN writes a fresh one (Settings › BACKUP)')
        : warn(`BACKUP — this computer stays STANDBY: the BACKUP may have taken over and cannot be heard — check the network, or press ${actionOf(me)} (Settings › BACKUP)`);
    case 'standby': return info(`BACKUP — ${host} is LIVE · this computer is STANDBY and follows it`);
    case 'copying': {
      const songs = num(ev.songs), proj = num(ev.projectBytes), n = num(ev.toCopy) ?? 0, bytes = num(ev.bytesToCopy) ?? 0;
      const what = [songs !== null && plural(songs, 'song'), proj !== null && `${size(proj)} project`].filter(Boolean).join(', ');
      return info(`BACKUP — copying the show from ${host}${what ? `: ${what}` : ''}${n > 0 ? ` · ${plural(n, 'song')} to copy (${size(bytes)})` : ''}`);
    }
    case 'in-sync': {
      const ms = num(ev.armInMs);
      const rev = num(ev.rev), arm = num(ev.armInSec) ?? (ms !== null ? ms / 1000 : 10);
      return info(`BACKUP — in step with ${host}${rev !== null ? ` at change ${rev}` : ''}${arm > 0 ? ` · armed in ${Math.round(arm)} s` : ''}`);
    }
    case 'armed': return info(`BACKUP — ARMED: this computer takes over if ${host} is quiet for 3 s`);
    case 'disarmed': return info(`BACKUP — no longer armed: ${backupNotArmedWords(str(ev.why) || str(ev.reason) || str(ev.armWhyNot), host)}`);
    case 'peer-quiet': {
      // the host's `armed` and `veto`: a takeover is promised only when one would come
      const q = num(ev.quietMs), limit = num(ev.limitMs) ?? 3000;
      const veto = backupVetoWords(str(ev.veto), `the ${otherDesignation(me)}`);
      const next = ev.armed === false ? 'this computer is not armed — it does not take over by itself'
        : veto ? `no takeover while ${veto}`
        : `taking over in ${secs(q === null ? limit - 1000 : limit - q, '2.0 s')} unless it is heard`;
      return warn(`BACKUP — ${host} went quiet (${secs(q, '1.0 s')}) · ${next}`, ONCE.quiet);
    }
    case 'peer-back': return info(`BACKUP — ${host} is heard again after ${secs(num(ev.afterMs), 'a moment')} — nothing changed`);
    case 'took-over': {
      const from = hostOf(ev, ctx, 'fromHost'), at = timeOf(ev);
      switch (str(ev.cause)) {
        case 'quiet': return warn(`BACKUP — this computer (${me}) took over from ${from} at ${at} — it was quiet for ${secs(num(ev.quietMs), '3.0 s')} · outputs are LIVE here`);
        case 'page': return warn(`BACKUP — this computer took over from ${from} at ${at} — its window stopped for ${secs(num(ev.quietMs), '3.0 s')} while it played`);
        case 'showLost': return warn(`BACKUP — this computer took over from ${from} at ${at} — its window reloaded with no show open while it played`);
        case 'link': return warn(`BACKUP — this computer took over from ${from} at ${at} — it lost the show network`);
        case 'bye': return warn(`BACKUP — ${from} quit · this computer took over at once`);
        default: return warn(`BACKUP — this computer took over from ${from} at ${at}${str(ev.cause) ? ` (${str(ev.cause)})` : ''} · outputs are LIVE here`);
      }
    }
    case 'took-over-not-ready': {
      const t = clean(str(ev.title));
      return warn(`BACKUP — took over before ${t ? `"${t}"` : 'the current song'} was ready here — it plays once its audio is decoded`);
    }
    case 'taken-over': {
      const by = hostOf(ev, ctx, 'byHost');
      return warn(`BACKUP — ${by} took over from this computer at ${timeOf(ev)} · this computer is STANDBY now; ${me === 'MAIN' ? 'RECLAIM gives the show back' : 'TAKE OVER takes it back'}`);
    }
    case 'not-taking-over': {
      // the host's `why`: the veto's code, or 'unarmed'
      const why = str(ev.why);
      const veto = str(ev.veto) || (why !== 'unarmed' ? why : '');
      const live = `the ${otherDesignation(me)}`;
      return veto
        ? warn(`BACKUP — ${host} went quiet but this computer did NOT take over: ${backupVetoWords(veto, live)}`)
        : warn(`BACKUP — ${host} went quiet but this computer is not armed — it does not take over by itself`);
    }
    case 'handover-done': {
      const at = timeOf(ev);
      const promoted = str(ev.side) ? str(ev.side) === 'promote' : str(ev.role) === 'live';
      if (promoted) return me === 'MAIN'
        ? warn(`BACKUP — RECLAIM: this computer (MAIN) took over from ${host} at ${at} · ${host} stands by`)
        : warn(`BACKUP — TAKE OVER: this computer took over from ${host} at ${at} · ${host} stands by`);
      return me === 'BACKUP'
        ? warn(`BACKUP — ${host} reclaimed the show at ${at} · this computer is STANDBY`)
        : warn(`BACKUP — ${host} took the show over at ${at} · this computer is STANDBY`);
    }
    case 'forced':
      return str(ev.problem) === 'nobody-live'
        ? warn(`BACKUP — ${actionOf(me)}: nobody was LIVE — this computer is LIVE now`)
        : warn(`BACKUP — ${actionOf(me)} ANYWAY (${problemWords(str(ev.problem) || str(ev.reason), host)}) · no DMX overlap: one zero frame, then ${host} stops`);
    case 'handover-failed': {
      // the host's `why`: 'no-ack' (no answer in 250 ms) or 'refused' with the other computer's `reason`
      const failure = str(ev.why) || str(ev.failure);
      return failure === 'refused' || (failure !== 'no-ack' && !!str(ev.reason))
        ? warn(`BACKUP — ${actionOf(me)} refused by ${host}: ${refusalWords(str(ev.reason))} — nothing changed`)
        : warn(`BACKUP — ${actionOf(me)} did not reach ${host} — nothing changed`);
    }
    case 'handover-fallback': return warn(`BACKUP — ${host} did not go LIVE after the hand-over · this computer is LIVE again`);
    case 'fenced': return warn(`BACKUP — ${host} is LIVE with a newer term · this computer stands by at once`);
    // only at one term (an older term is `fenced`): the MAIN stays LIVE and the BACKUP stands down
    case 'two-live': return warn('BACKUP — both computers said LIVE at the same term · the MAIN stays LIVE; this computer stands down');
    case 'stale-live': return warn(`BACKUP — ${host} still says LIVE at an older term — it stands down when it hears this one`);
    case 'peer-backup-off': return warn(`BACKUP — BACKUP was switched off on ${host} — this computer stays STANDBY: switch BACKUP off here too, or TAKE OVER`);
    case 'show-changed': {
      const name = clean(str(ev.name));
      // the copy comes once the LIVE computer publishes a show — after File › New there, only when a show is open again
      return info(`BACKUP — the show changed on ${host}${name ? ` ("${name}")` : ''} · full copy when a show is open on ${host}`);
    }
    case 'side-copy': return info(`BACKUP — kept this computer's own copy as "${basename(str(ev.file)) || 'a copy beside the show'}" before the copy`);
    case 'second-folder': return info(`BACKUP — "${clean(str(ev.title)) || 'a song'}" gets a second song folder here: this computer has the same audio under another song`);
    case 'dmx-tail': return info('BACKUP — DMX hand-over: this computer sends the same DMX for 11 s, then one zero frame');
    case 'dmx-zero': {
      const u = Array.isArray(ev.universes) ? ev.universes.length : num(ev.universes) ?? 0;
      return info(`BACKUP — DMX: one zero frame to ${plural(u, 'universe')}, then nothing`);
    }
    case 'slip-reverted': return info('BACKUP — an edit on this STANDBY computer was undone — the LIVE computer edits the show');
    case 'deck-hold': return info(`BACKUP — DECK SYNC holds FOLLOW until player ${num(ev.player) ?? '?'} is heard again (joining the players, about 4 s)`);
    case 'tc-self': {
      const eng = num(ev.eng) ?? ((num(ev.slot) ?? -1) + 1);
      return warn(`BACKUP — ${eng > 0 ? `ENG ${eng}` : 'a FOLLOW engine'} stops following: it followed ${host}'s own timecode`);
    }
    case 'analysis-applied': return info(`BACKUP — "${clean(str(ev.title)) || 'the song'}" now plays ${host}'s analysis`);
    case 'midi-suspect': return info(`BACKUP — MIDI held for ${secs(num(ev.ms), 'a moment')} after this window stalled, until the host confirmed it is LIVE`);
    case 'page-slow': {
      const hz = num(ev.hz);
      return warn(`BACKUP — this window runs at ${hz === null ? 'a few' : Math.round(hz)} Hz while it stands by — keep it visible and the computer plugged in`, ONCE.slow);
    }
    case 'rejected': {
      const n = num(ev.n) ?? 1;
      const why = REJECTED[str(ev.why)] ?? (str(ev.why) || 'not signed');
      return warn(`BACKUP — dropped ${plural(n, 'message')} that ${n === 1 ? 'was' : 'were'} not the other computer's (${why})`);
    }
    case 'boot-unclean': return warn('BACKUP — StruKture stopped unexpectedly on this computer last time while it was LIVE');
    default: return { level: ev.level === 'warn' ? 'warn' : 'info', msg: `BACKUP — ${ev.code.replace(/-/g, ' ')}` };
  }
}
