/**
 * Test-only: a pretend native BACKUP host [0.43.0] — window.__JUCE__ answering the eight backup* functions the way
 * WebBridgeBackup.cpp does (a status shaped as BackupStatus, a ring of seq-numbered messages returned after the seq
 * asked for), the boot user script's `__STRUKTURE_BACKUP_BOOT__` and queue, and a recorder of every
 * `strukture_backup_out` message the page sent. Tests drive what the host "says" with inbox() and role().
 *
 *   const host = installBackupHost({ role: 'standby' });
 *   startBackup();
 *   host.role({ role: 'live', epoch: 3 });       // the role message and its holds, delivered through the inbox
 *   expect(host.out('push').length).toBeGreaterThan(0);
 */
import type {
  BackupDesignation, BackupInMsg, BackupRole, BackupStatus, PageHolds, StandbyAudio,
} from '@/engine/backupProtocol';

/** A status with every key (the golden's shape): BACKUP on, this computer the MAIN, booting, nobody heard. */
export function fakeStatus(o: Partial<BackupStatus> = {}): BackupStatus {
  const base: BackupStatus = {
    ok: true, native: true, enabled: true, corrupt: false, designation: 'MAIN', designationSet: true,
    role: 'boot', since: null, epoch: 0, term: 0,
    watch: 'none', quietMs: 0, limitMs: 3000, cause: '', veto: '',
    armed: false, armedSinceMs: null, armWhyNot: 'never-live', inSync: false, inSyncForMs: 0,
    compat: 'unknown', compatWhy: '', token: 'TEST-2345-6789-ABCD-EFGH', tokenId: '3fa9c01b', tokenError: '',
    tcpPort: 47950, udpPort: 47959, iface: 'wired', ifaceName: '', peerAddress: '', allowRouted: false,
    standbyAudio: 'silent', listening: ['192.168.1.5:47950'], listenError: '', listenCode: '',
    publicAdapters: [], muteAvailable: true, muted: false, windowSpeed: 'full',
    peer: null,
    session: { up: false, sinceMs: null, rttMs: null, offsetMs: null },
    holds: { osc: true, dmx: true, timecode: true, ltcNative: true, roles: true, tail: false }, holdsSeq: 0,
    held: { osc: 0, dmx: 0, timecode: 0, ltcBlocks: 0, midi: 0, refused: 0, sinceMs: null },
    mirror: { showId: '', rev: 0, appliedRev: 0, lagParts: 0, lastPartAgoMs: null },
    files: { queued: 0, doneFiles: 0, totalFiles: 0, bytesLeft: 0, rateBps: 0, current: '', lastError: '' },
    lastTakeover: null, lastReclaim: null, bootDecision: '', lastExit: 'clean',
    liveness: { selfStalls: 0 }, rejected: { mac: 0, replay: 0, session: 0, size: 0, json: 0 },
    witness: { sources: [], artnetTc: '', showAdapters: [], sn: null },
    events: [], eventSeq: 0, eventsDropped: 0,
  };
  return { ...base, ...o };
}

/** The other computer as the status shows it: heard, paired, the BACKUP standing by. */
export function fakePeer(o: Partial<NonNullable<BackupStatus['peer']>> = {}): NonNullable<BackupStatus['peer']> {
  return {
    heard: true, paired: true, designation: 'BACKUP', host: 'STAGE-B', version: '0.43.0', build: '160',
    proto: 1, sch: 9, anv: 1, ev: 'strukture.eval.3', lf: 'strukture.lanes.1',
    role: 'standby', epoch: 1, heardAgoMs: 20, tcpAgoMs: 40, heardYouMs: 20,
    pageAgeMs: 16, pageHz: 60, pageHidden: false, busy: '', playing: false, armed: true, inSync: true,
    sn: 1, paths: [{ local: 'Ethernet 2', adapter: 'Ethernet 2', peer: '192.168.1.6', state: 'ok', ageMs: 20 }],
    readiness: null, ...o,
  };
}

const HOLD_ALL: PageHolds = { osc: true, dmx: true, midi: true, audio: true };
const OPEN_ALL: PageHolds = { osc: false, dmx: false, midi: false, audio: false };

export interface FakeBackupHost {
  status: BackupStatus;
  /** every native call, in order */
  calls: [string, unknown[]][];
  /** every strukture_backup_out message, in order */
  sent: { kind: string; [k: string]: unknown }[];
  /** the messages of one kind the page sent */
  out(kind: string): { kind: string; [k: string]: unknown }[];
  /** the ring (seq-numbered messages); backupStatus returns those after the seq asked for */
  ring: BackupInMsg[];
  /** the host's native mono clock (s) and its offset from the page's performance.now() (ms): mono = (perf − offsetMs) / 1000 */
  monoOffsetMs: number;
  monoNow(): number;
  /** post messages: numbered into the ring and (unless `deliver: false`) delivered through the inbox now; a `holds` message
   *  is a new holds state, stamped with the next holdsSeq (the status's moves with it) unless it carries one */
  inbox(msgs: Partial<BackupInMsg>[], o?: { deliver?: boolean; monoSec?: number; seq?: boolean }): BackupInMsg[];
  /** the host's role change: the status follows, a `role` and a `holds` message are posted and delivered */
  role(c: { role: BackupRole; epoch: number; cause?: string; holds?: PageHolds; fireFloor?: { songId: string; sec: number }; forced?: boolean }, o?: { deliver?: boolean }): void;
  /** a `beat` as the host sends one every 100 ms (with `holds`, stamped with the status's holdsSeq: the host's holds state now) */
  beat(o?: { role?: BackupRole; epoch?: number; holds?: PageHolds; monoSec?: number }, deliver?: { deliver?: boolean }): void;
  /** the host restarted: its ring and its seq start over */
  restart(): void;
}

/**
 * Install the host. `enabled` (default true) writes the boot script's word (every hold held); `role` and `designation`
 * seed the status; `older` installs a host without the backup functions; `queued` deliveries wait in the boot queue as
 * they would before the page's module ran.
 */
export function installBackupHost(o: { enabled?: boolean; role?: BackupRole; designation?: BackupDesignation; epoch?: number; standbyAudio?: StandbyAudio;
  peer?: Partial<NonNullable<BackupStatus['peer']>> | null; older?: boolean; monoOffsetMs?: number } = {}): FakeBackupHost {
  const enabled = o.enabled !== false;
  window.__STRUKTURE_BACKUP_BOOT__ = enabled ? { enabled: true, designation: o.designation ?? 'MAIN', holds: { ...HOLD_ALL }, standbyAudio: o.standbyAudio ?? 'silent' } : { enabled: false };
  window.__STRUKTURE_BACKUP_Q__ = [];
  window.__STRUKTURE_BACKUP_IN__ = (m: unknown) => { window.__STRUKTURE_BACKUP_Q__!.push(m); };
  const role = enabled ? o.role ?? 'boot' : 'off';
  const live = role === 'live';
  const status = fakeStatus({
    enabled, role, designation: o.designation ?? 'MAIN', epoch: o.epoch ?? 0, term: (o.epoch ?? 0) >> 1, standbyAudio: o.standbyAudio ?? 'silent',
    holds: { osc: enabled && !live, dmx: enabled && !live, timecode: enabled && !live, ltcNative: enabled && !live, roles: enabled && !live, tail: false },
    peer: o.peer === null || o.peer === undefined ? null : fakePeer(o.peer),
    session: o.peer ? { up: true, sinceMs: Date.now(), rttMs: 1, offsetMs: 0 } : { up: false, sinceMs: null, rttMs: null, offsetMs: null },
    holdsSeq: 1,
  });
  let seq = 0;
  const h: FakeBackupHost = {
    status, calls: [], sent: [], ring: [],
    monoOffsetMs: o.monoOffsetMs ?? -5000,
    out: (kind) => h.sent.filter((m) => m.kind === kind),
    monoNow: () => (performance.now() - h.monoOffsetMs) / 1000,
    inbox(msgs, x = {}) {
      const posted = msgs.map((m) => {
        const msg = { ...m } as BackupInMsg;
        if (msg.kind === 'holds') {
          if (typeof msg.holdsSeq !== 'number') msg.holdsSeq = status.holdsSeq + 1;
          status.holdsSeq = Math.max(status.holdsSeq, msg.holdsSeq);
        }
        if (x.seq !== false && msg.seq === undefined) msg.seq = ++seq;
        else if (typeof msg.seq === 'number') seq = Math.max(seq, msg.seq);
        h.ring.push(msg);
        return msg;
      });
      if (h.ring.length > 1000) h.ring = h.ring.slice(-1000);
      status.eventSeq = seq;
      if (x.deliver !== false) window.__STRUKTURE_BACKUP_IN__?.({ monoSec: x.monoSec ?? h.monoNow(), msgs: posted });
      return posted;
    },
    role(c, x = {}) {
      const holds = c.holds ?? (c.role === 'live' || c.role === 'off' ? OPEN_ALL : HOLD_ALL);
      status.role = c.role;
      status.epoch = c.epoch;
      status.term = c.epoch >> 1;
      status.enabled = c.role !== 'off';
      status.holds = { osc: holds.osc, dmx: holds.dmx, timecode: holds.osc, ltcNative: holds.audio, roles: holds.midi, tail: false };
      h.inbox([
        { kind: 'role', role: c.role, epoch: c.epoch, cause: c.cause ?? 'quiet', peerDesignation: 'BACKUP', peerHost: 'STAGE-B', atMono: h.monoNow(), forced: !!c.forced, ...(c.fireFloor ? { fireFloor: c.fireFloor } : {}) } as Partial<BackupInMsg>,
        { kind: 'holds', ...holds } as Partial<BackupInMsg>,
      ], x);
    },
    beat(b = {}, x = {}) {
      h.inbox([{ kind: 'beat', role: b.role ?? status.role, epoch: b.epoch ?? status.epoch, watch: status.watch, monoSec: b.monoSec ?? h.monoNow(), artnetTc: '', ...(b.holds ? { holds: b.holds, holdsSeq: status.holdsSeq } : {}) } as Partial<BackupInMsg>], x);
    },
    restart() { seq = 0; h.ring = []; status.eventSeq = 0; },
  };
  const answer = (name: string, args: unknown[]): unknown => {
    h.calls.push([name, args]);
    switch (name) {
      case 'backupStatus': {
        const since = Number(args[0]) || 0;
        return { ...status, events: h.ring.filter((m) => (m.seq ?? 0) > since).map((m) => ({ ...m })), eventSeq: seq };
      }
      case 'backupClock': return { monoSec: h.monoNow() };
      case 'backupConfigure': Object.assign(status, args[0] as object); return { ...status, events: [], eventSeq: seq };
      case 'backupNewToken': case 'backupSetToken': return { ...status, events: [], eventSeq: seq };
      case 'backupTakeOver': return { ok: true, phase: 'handover', atMono: h.monoNow() + 0.3 };
      case 'backupInterfaces': return [];
      case 'backupServe': return { ok: true, url: 'file-route/backup/0' };
      default: return { ok: true };
    }
  };
  const emitEvent = (name: string, payload: unknown) => { if (name === 'strukture_backup_out') h.sent.push(payload as { kind: string }); };
  window.__JUCE__ = o.older
    ? { backend: { emitEvent, addEventListener: () => undefined } }
    : { backend: { emitEvent, addEventListener: () => undefined, invoke: (name: string, args: unknown[]) => answer(name, args) } };
  return h;
}

/** Remove the host and the boot script's word. */
export function uninstallBackupHost(): void {
  delete window.__JUCE__;
  delete window.__STRUKTURE_BACKUP_BOOT__;
  delete window.__STRUKTURE_BACKUP_Q__;
  delete window.__STRUKTURE_BACKUP_IN__;
}

/** Let the promise chains run (the parts' dynamic imports, the role steps). */
export async function settle(n = 6): Promise<void> {
  for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 0));
}
