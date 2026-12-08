/**
 * SHOW CHECK › BACKUP [0.43.0] (§4.2): would this pair take over cleanly now? Which computer is LIVE leads the report —
 * two LIVE or nobody LIVE, the versions, armed, a veto, the other computer heard and paired, the copy in step, the
 * network BACKUP listens on, the page rates, a takeover not yet acknowledged, the rig's witnesses and its local outputs,
 * the analyses that differ, and a note while this computer stands by. Every check stands down while BACKUP is off, so a
 * fresh show reads OK. A finding never names the other computer ("the MAIN", "the BACKUP", "the other computer") and
 * carries no address. Every fix opens Settings › BACKUP; none takes over — the operator's two clicks there do.
 *
 * `backupStandsDown` is the rule the other areas read ("would it work if it took over", Q10): what a STANDBY holds by
 * design — timecode out, OSC, DMX, the transport apps, Arena LIVE, TEST LIVE, joining the players — is not judged on it.
 * The veto and not-armed clauses are the LOG's too (backupLog.ts imports them).
 */
import type { ShowFix } from '../showCheckStore';
import type { CheckDef, RawFinding, ShowBackup, ShowCtx } from './types';
import { nameList, plural, subject } from './util';

const AREA = 'BACKUP' as const;

const OPEN_BACKUP: ShowFix = { label: 'OPEN SETTINGS › BACKUP', show: { settings: 'backup' }, help: 'Opens Settings › BACKUP, where the pair is set up and TAKE OVER / RECLAIM are.' };

/** BACKUP is on for this computer, in the desktop app: every BACKUP check's gate starts here */
const on = (c: ShowCtx): boolean => c.native && c.backup.on;

/** This computer stands by (or has not decided yet): its outputs are held, so what they would send is not judged here. */
export function backupStandsDown(c: Pick<ShowCtx, 'backup'>): boolean {
  return c.backup.on && c.backup.role !== 'live';
}

/** the other computer by its designation: "the BACKUP" from the MAIN, "the MAIN" from the BACKUP */
const otherOf = (b: Pick<ShowBackup, 'designation'>): string => (b.designation === 'MAIN' ? 'the BACKUP' : 'the MAIN');
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** 12044 → "12 044" */
const digits = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const sec = (s: number | null): string => (s === null ? 'a while' : `${Math.max(1, Math.round(s))} s`);

/**
 * The veto's sentence (§1.4.10): the LOG, the chip and SHOW CHECK say the same. `live` is the computer that went quiet
 * as a finding names it — the MAIN, unless the MAIN is the one standing by.
 */
export function backupVetoWords(veto: string, live = 'the MAIN'): string {
  switch (veto) {
    case 'main-heard': return `it still hears ${live} on the show network — only the link between the two computers is down`;
    case 'deaf': return 'it hears nothing of the show network — its own cable or firewall';
    case 'adapter-down': return 'its own network adapter is down';
    case 'public': return `Windows moved its network to Public, and nothing from ${live} has come through it since`;
    default: return '';
  }
}

/**
 * What counts as hearing the show network for `deaf` [X17]: only what does not come from the LIVE computer — the
 * players and mixers on DJ Link and the programs that send this computer OSC or Art-Net timecode. The LIVE computer's own
 * traffic never counts, nor Ableton Link (a dead peer stays listed until Link's own timeout).
 */
const DEAF_WITNESSES = (live: string) => `Only what does not come from ${live} counts here: the players and mixers on DJ Link and the programs that send this computer OSC or Art-Net timecode — never ${live}'s own traffic, nor Ableton Link.`;

/** Why a STANDBY is not (or no longer) armed, as a clause — the host's codes (§1.4.12) and what the LIVE computer reads in the STANDBY's report. */
export function backupNotArmedWords(code: string, live = 'the LIVE computer'): string {
  switch (code) {
    case 'never-live': return `it has not heard ${live} LIVE this session`;
    case 'not-in-sync': return 'never in step for 10 s';
    case 'versions': return 'the versions differ';
    case 'show-changed': return `the show changed on ${live}`;
    case 'page': return 'its page is not running';
    case 'off': return 'BACKUP is off';
    case 'token': return 'the pair token changed';
    case 'role': return 'its role changed';
    case 'copying': return 'it is still copying the show';
    case 'waiting': return 'it waits to copy the new show until its transport stops';
    case 'transport': return 'its transport is not in step';
    default: return code ? code.replace(/-/g, ' ') : 'it has not been in step for 10 s yet';
  }
}

/** The STANDBY of the pair: this computer, or the other one standing by while this one is LIVE (paired). */
const standbyHere = (b: ShowBackup) => b.role === 'standby';
const standbyThere = (b: ShowBackup) => b.role === 'live' && b.paired && b.peerRole === 'standby';

/** what leaves this computer on its own cables, in words */
const LOCAL_WORDS: Record<string, string> = { music: 'the music', 'ltc-card': 'LTC on a sound card', 'midi-usb': 'MIDI over USB' };

export const BACKUP_CHECKS: CheckDef[] = [
  {
    // both LIVE: the one with the older term (at one term, the BACKUP) stands down the moment the two hear each other — a short grace lets a
    // hand-over's own instant pass; nobody LIVE has the boot window (5 s) and more to settle
    id: 'backup-two-live', area: AREA, title: 'The two computers do not agree who is LIVE', severity: 'problem', reads: ['machine'],
    gate: on,
    run: (c) => {
      const b = c.backup;
      if (b.twoLive) {
        return {
          reason: 'two', title: 'Both computers say LIVE', fix: OPEN_BACKUP,
          detail: 'Both computers say LIVE — outputs go out twice and two StruKtures may talk to the players. The one with the older term stands down as soon as the two hear each other — at the same term, the BACKUP; check the network between them.',
        };
      }
      if (!b.nobodyLive) return null;
      if (b.role === 'ambiguous' && !b.peerHeard) {
        return {
          reason: 'unsure', title: 'This computer cannot tell who is LIVE', fix: OPEN_BACKUP,
          detail: `This computer is not LIVE and cannot hear the other computer: ${otherOf(b)} may have taken over, or nothing sends the show. Check the network between them; TAKE OVER here only if the other computer is not running the show.`,
        };
      }
      return { reason: 'nobody', title: 'Neither computer is LIVE', fix: OPEN_BACKUP, detail: 'Neither computer is LIVE — nothing sends the show. TAKE OVER on the one that should run it.' };
    },
    graceMs: (f) => (f.reason === 'two' ? 2000 : 10000),
  },
  {
    id: 'backup-version', area: AREA, title: 'The two computers run different StruKture versions', severity: 'problem', reads: ['machine'],
    gate: (c) => on(c) && c.backup.compat !== 'unknown',
    run: (c) => {
      const b = c.backup;
      if (b.compat === 'refused') {
        const differ = b.schemaThere !== null && b.schemaHere > 0 && b.schemaThere !== b.schemaHere ? `schema ${b.schemaHere} here, ${b.schemaThere} there`
          : b.versionThere && b.versionThere !== b.versionHere ? `${b.versionHere || 'this one'} here, ${b.versionThere} there` : 'their analysis or routing formats differ';
        return {
          severity: 'problem', reason: 'refused', fix: OPEN_BACKUP,
          detail: `The two computers run different StruKture releases (${differ}): nothing is copied and ${b.designation === 'BACKUP' ? 'this computer' : 'the BACKUP'} never takes over by itself. Install the same release on both.`,
        };
      }
      if (b.compat !== 'warn') return null;
      const detail = b.versionThere && b.versionThere !== b.versionHere
        ? `The two computers run different versions of StruKture (${b.versionHere || 'this one'} here, ${b.versionThere} there): the show is copied, but they may play it a little differently. Install one version on both.`
        : `The two computers run different builds of ${b.versionHere || 'StruKture'} (${b.buildHere || '?'} here, ${b.buildThere || '?'} there): the show is copied, but they may play it a little differently. Install one build on both.`;
      return { severity: 'warning', reason: 'build', title: 'The two computers run different StruKture builds', detail, fix: OPEN_BACKUP };
    },
  },
  {
    // paired for 30 s and still not armed: the first copy may take minutes, and until it is through a takeover would not come
    id: 'backup-not-armed', area: AREA, title: 'The BACKUP would not take over now', severity: 'problem', reads: ['machine'],
    gate: (c) => on(c) && c.backup.paired,
    run: (c) => {
      const b = c.backup;
      if (b.compat === 'refused' || (b.pairedForSec ?? 0) < 30) return null;     // backup-version says why, or the pair is new
      if (standbyHere(b) && !b.armed) {
        // in step but not for 10 s yet: the host gives no code
        const why = b.armWhyNot || (b.inSync ? '' : 'not-in-sync');
        return {
          reason: why || 'arming', title: 'This computer would not take over now', fix: OPEN_BACKUP,
          detail: `If the LIVE computer stopped now, this computer would NOT take over: ${backupNotArmedWords(why, otherOf(b))}.`,
        };
      }
      if (standbyThere(b) && !b.peerArmed) {
        return {
          reason: b.peerNotArmedWhy || 'not-in-sync', title: `${cap(otherOf(b))} would not take over now`, fix: OPEN_BACKUP,
          detail: `If this computer stopped now, ${otherOf(b)} would NOT take over: ${backupNotArmedWords(b.peerNotArmedWhy || 'not-in-sync', 'this computer')}.`,
        };
      }
      return null;
    },
  },
  {
    id: 'backup-veto', area: AREA, title: 'The LIVE computer went quiet and this computer did not take over', severity: 'problem', reads: ['machine'],
    gate: (c) => on(c) && c.backup.role !== 'live',
    run: (c) => {
      const b = c.backup;
      if (b.watch !== 'vetoed') return null;
      const live = otherOf(b);
      return {
        reason: b.veto || 'veto', fix: OPEN_BACKUP,
        detail: `${cap(live)} went quiet but this computer did not take over: ${backupVetoWords(b.veto, live) || 'something on its own side stopped it'}.${b.veto === 'deaf' ? ` ${DEAF_WITNESSES(live)}` : ''}`,
      };
    },
  },
  {
    // a pair that was paired this run and lost the other computer: on the LIVE one nothing would take over
    id: 'backup-peer-silent', area: AREA, title: 'The other computer is not heard', severity: 'problem', reads: ['machine'],
    gate: (c) => on(c) && c.backup.pairedThisSession,
    run: (c) => {
      const b = c.backup;
      if (b.peerHeard) return null;
      return b.role === 'live'
        ? { severity: 'problem', reason: 'live', fix: OPEN_BACKUP, detail: `${cap(otherOf(b))} has not been heard for ${sec(b.peerSilentSec)} — if this computer fails now, nothing takes over.` }
        : { severity: 'warning', reason: 'standby', fix: OPEN_BACKUP, detail: `The LIVE computer has not been heard for ${sec(b.peerSilentSec)} and this computer did not take over (see BACKUP above).` };
    },
    graceMs: 10000,
  },
  {
    // a change on its way is normal (a second or two): the grace lets it land; behind for a minute while the show plays is a problem
    id: 'backup-not-in-sync', area: AREA, title: 'The BACKUP is not in step with the show', severity: 'warning', reads: ['machine'],
    gate: (c) => on(c) && c.backup.compat !== 'refused' && (standbyHere(c.backup) ? c.backup.paired : standbyThere(c.backup)),
    run: (c) => {
      const b = c.backup;
      const lag = Math.max(0, b.revLive - b.revCopy);
      const songs = b.songsMissing;
      if (lag === 0 && songs === 0) return null;
      const parts = [lag > 0 && `${plural(lag, 'change')} behind`, songs > 0 && `${plural(songs, 'song')} ${songs === 1 ? 'is' : 'are'} still copying`].filter((x): x is string => !!x);
      const who = standbyHere(b) ? 'This computer is' : `${cap(otherOf(b))} is`;
      const problem = standbyHere(b) && b.behindSec >= 60 && b.peerPlaying;
      return {
        severity: problem ? 'problem' : 'warning', reason: problem ? 'behind-playing' : lag > 0 ? 'behind' : 'copying', fix: OPEN_BACKUP,
        detail: `${who} ${parts.join(' and ')} — it would take over with an older show.${problem ? ` It has been behind for ${Math.round(b.behindSec)} s while the LIVE computer plays.` : ''}`,
      };
    },
    graceMs: 10000,
  },
  {
    id: 'backup-not-paired', area: AREA, title: 'BACKUP is on but this computer is not paired', severity: 'warning', reads: ['machine'],
    gate: (c) => on(c),
    run: (c) => {
      const b = c.backup;
      if (b.paired) return null;
      if (b.refusal === 'busy') return { reason: 'busy', fix: OPEN_BACKUP, detail: 'A third computer has the pair token: only one pair works — make a NEW TOKEN.' };
      if (b.refusal === 'designation') {
        const other = b.designation === 'MAIN' ? 'BACKUP' : 'MAIN';
        return { reason: 'designation', fix: OPEN_BACKUP, detail: `Both computers are set to ${b.designation} — set one of them to ${other} (Settings › BACKUP › This computer).` };
      }
      // nothing heard of the other computer at all, with a network Windows calls Public here: the firewall may be why
      // (backup-not-listening names a Public network only while the other computer is heard on another path)
      const pub = !b.refusal && b.publicNetwork
        ? ' Windows also calls a network of this computer Public: unless StruKture is allowed on public networks, the firewall lets nothing of the other computer through there — make it Private, or allow StruKture on public networks.'
        : '';
      return { reason: b.refusal === 'auth' ? 'token' : 'none', fix: OPEN_BACKUP, detail: `BACKUP is on but this computer is not paired — the other computer needs the same pair token (Settings › BACKUP › SET TOKEN).${pub}` };
    },
    // a pair that was up speaks for itself (peer-silent); a computer that cannot listen cannot pair (not-listening says why)
    suppressedBy: ['backup-peer-silent', 'backup-not-listening'], graceMs: 10000,
  },
  {
    id: 'backup-not-listening', area: AREA, title: 'BACKUP cannot hear the other computer on this network', severity: 'warning', reads: ['machine'],
    gate: (c) => on(c),
    run: (c): RawFinding | null => {
      const b = c.backup;
      switch (b.listenCode) {
        case 'port-in-use': return { reason: 'port', fix: OPEN_BACKUP, detail: `BACKUP cannot listen on port ${b.tcpPort} — another program has it. Close it, or pick another port on both computers (Settings › BACKUP › Port).` };
        case 'interface-missing': return { reason: 'adapter', fix: OPEN_BACKUP, detail: 'BACKUP cannot listen: the network adapter it is set to is not on this computer — pick one in Settings › BACKUP › Network.' };
        case 'no-interface': return { reason: 'no-adapter', fix: OPEN_BACKUP, detail: 'BACKUP cannot listen: no wired network is up on this computer — plug the show network in, or pick an adapter in Settings › BACKUP › Network.' };
        default: break;
      }
      // (only while the heartbeat does not come through: a Public network with StruKture allowed on it blocks nothing)
      if (b.publicAdapters.length) {
        return {
          reason: 'public', fix: OPEN_BACKUP, subjects: b.publicAdapters.map((a) => subject('net', a, a)),
          detail: `Windows calls this network Public and the heartbeat does not come through: the firewall blocks what the other computer sends there unless StruKture is allowed on public networks — make it Private, or allow StruKture on public networks (${nameList(b.publicAdapters, 3)}).`,
        };
      }
      if (!b.listening) return { reason: 'not-yet', fix: OPEN_BACKUP, detail: 'BACKUP is on but listens on no network yet, so the other computer cannot reach this one — check Settings › BACKUP › Network and Listening.' };
      return null;
    },
    graceMs: 5000,
  },
  {
    id: 'backup-page-rate', area: AREA, title: 'A BACKUP page runs slowly', severity: 'warning', reads: ['machine'],
    gate: (c) => on(c),
    run: (c) => {
      const b = c.backup;
      // a rate of 0 is one not measured yet (no frame counted): only a page that draws, slowly, is judged
      if (standbyThere(c.backup) && b.peerHeard) {
        const other = cap(otherOf(b));
        if (b.peerPageHidden) return { reason: 'hidden', fix: OPEN_BACKUP, detail: `${other}'s window hit an error and is hidden — it still follows; reload it when the show allows.` };
        if (b.peerPageHz !== null && b.peerPageHz > 0 && b.peerPageHz < 10) {
          const hz = Math.round(b.peerPageHz);
          return { reason: 'slow', fix: OPEN_BACKUP, detail: `${other}'s page runs at ${plural(hz, 'frame')} a second (minimised or asleep) — keep its window open and the computer plugged in.` };
        }
        return null;
      }
      if (standbyHere(b) && b.ownPageHz > 0 && b.ownPageHz < 10) {
        const hz = Math.round(b.ownPageHz);
        return { reason: 'own', fix: OPEN_BACKUP, detail: `This computer's page runs at ${plural(hz, 'frame')} a second while it stands by (minimised or asleep) — keep its window open and the computer plugged in.` };
      }
      return null;
    },
    graceMs: 10000,
  },
  {
    // a warning until RECLAIM (the role changes) or ACKNOWLEDGE: its subject is that takeover, so the next one is new
    id: 'backup-took-over', area: AREA, title: 'This computer took over the show', severity: 'warning', reads: ['machine'],
    gate: (c) => on(c) && c.backup.role === 'live',
    run: (c) => {
      const t = c.backup.lastTakeover;
      if (!t) return null;
      const b = c.backup;
      const other = otherOf(b);
      const why = t.cause === 'page' ? `${other}'s window stopped while it played` : t.cause === 'showLost' ? `${other}'s window reloaded with no show open while it played`
        : t.cause === 'link' ? `${other} lost the show network` : t.cause === 'bye' ? `${other} quit` : `${other} went quiet`;
      const after = b.designation === 'BACKUP'
        ? `The show runs from here now; RECLAIM on ${other} hands it back once it is in step.`
        : `The show runs from here now, as it should; ${other} stands by again once it is back.`;
      return {
        reason: t.cause, fix: OPEN_BACKUP, subjects: [subject('takeover', t.atWallMs, `TOOK OVER ${hhmm(t.atWallMs)}`)],
        detail: `This computer took over at ${hhmm(t.atWallMs)} — ${why}. ${after}`,
      };
    },
  },
  {
    id: 'backup-no-witness', area: AREA, title: 'Nothing on the show network tells a dead LIVE computer from a broken link', severity: 'info', reads: ['machine'],
    gate: (c) => on(c) && standbyHere(c.backup) && c.backup.armed,
    run: (c) => {
      if (!c.backup.noWitness) return null;
      const live = otherOf(c.backup);
      return {
        fix: OPEN_BACKUP,
        detail: `This rig gives this computer nothing on the show network but ${live} itself to tell a dead ${live.replace('the ', '')} from a broken link — no player or mixer on DJ Link, no program sending it OSC or Art-Net timecode (Ableton Link does not count). Add a direct cable between the two computers as a second path.`,
      };
    },
  },
  {
    id: 'backup-local-outputs', area: AREA, title: 'Some outputs leave this computer on its own cables', severity: 'info', reads: ['machine', 'settings', 'songs', 'routes', 'timecode'],
    gate: (c) => on(c) && c.backup.role === 'live' && c.backup.localOutputs.length > 0,
    run: (c) => {
      const what = c.backup.localOutputs.map((k) => LOCAL_WORDS[k] ?? k);
      const one = what.length === 1;
      return {
        fix: OPEN_BACKUP, reason: c.backup.localOutputs.join('+'),
        detail: `${cap(nameList(what, 3))} ${one ? 'leaves' : 'leave'} each computer on its own cables: at a takeover ${one ? 'it comes' : 'they come'} from the other computer, and a computer that lost only its network keeps sending ${one ? 'it' : 'them'}. Use a hardware A/B switch, or carry ${one ? 'it' : 'them'} from one computer only.`,
      };
    },
  },
  {
    id: 'backup-analysis-differs', area: AREA, title: 'Songs have an analysis of their own on the BACKUP', severity: 'info', reads: ['machine'],
    gate: (c) => on(c) && (standbyHere(c.backup) || standbyThere(c.backup)),
    run: (c) => {
      const b = c.backup;
      const n = b.analysisDiffers;
      if (n <= 0) return null;
      const songs = `${plural(n, 'song')} ${n === 1 ? 'has' : 'have'} an analysis of ${n === 1 ? 'its' : 'their'} own`;
      const other = otherOf(b);
      return standbyHere(b)
        ? { fix: OPEN_BACKUP, title: 'Songs have an analysis of their own here', detail: `${cap(songs)} on this computer that differs from ${other}'s — while BACKUP is on ${other}'s plays here (Backup\\analysis), so nothing moves.` }
        : { fix: OPEN_BACKUP, detail: `${cap(songs)} on ${other} that differs from this computer's — while BACKUP is on this computer's plays there too, so nothing moves.` };
    },
  },
  {
    id: 'backup-standby', area: AREA, title: 'This computer is STANDBY', severity: 'info', reads: ['machine'],
    gate: (c) => on(c) && (c.backup.role === 'standby' || c.backup.role === 'boot'),
    run: (c) => {
      const b = c.backup;
      if (b.role === 'boot') return { reason: 'boot', title: 'This computer is finding the other computer', fix: OPEN_BACKUP, detail: 'BACKUP holds this computer\'s outputs while it finds the other computer — a few seconds.' };
      const held = b.held.osc + b.held.dmx > 0 ? `${digits(b.held.osc)} OSC, ${digits(b.held.dmx)} DMX held` : 'nothing held yet';
      return {
        reason: b.armed ? 'armed' : 'not-armed', fix: OPEN_BACKUP,
        detail: `This computer is STANDBY: its outputs are held silent (${held}) and it follows the LIVE computer; ${b.armed ? 'it takes over after about 3 s of quiet' : 'it does not take over by itself until it is ARMED (see above)'}.`,
      };
    },
  },
];
