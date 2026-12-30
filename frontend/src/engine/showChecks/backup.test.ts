import { afterEach, describe, expect, it } from 'vitest';
import { BACKUP_CHECKS, backupStandsDown, backupVetoWords } from './backup';
import { fxApp, fxBackup, fxRoute, factoryRoutes, showCtx, type DeepPartial } from './fixtures';
import { backupLocalOutputs, deriveBackup, emptyBackup } from './derive';
import { AREA_SUMMARIES, SHOW_CHECKS } from './index';
import { isSkip } from './util';
import { evaluateShowChecks } from '../showCheck';
import { gateShowFix, gateShowReport, publishShowReport, setShowCheckStandby, STANDBY_FIX_HELP, useShowCheck, verdictOf, type ShowFix, type ShowReport } from '../showCheckStore';
import { backupVetoWords as logVetoWords } from '../backupLog';
import { readShowContext, resetShowContextForTest } from '../showCheckContext';
import { applyBackupStatus, resetBackupStoreForTest, useBackup, type BackupView } from '../backupStore';
import { resetBackupGateForTest } from '../backupGate';
import { fakePeer, fakeStatus, installBackupHost, uninstallBackupHost } from '@/test/backupTestKit';
import { SETTINGS_TABS } from '@/settings/settings';
import { isGenericHelp } from '@/shell/hoverHelpContent';
import type { RawFinding, ShowBackup, ShowCtx, Skip } from './types';
import type { BackupPath, StandbyReadiness } from '../backupProtocol';

/**
 * 0.43.0 SHOW CHECK › BACKUP — the 14 checks of the pair, each on the scene that makes it speak and quiet otherwise;
 * every one stands down while BACKUP is off; the other areas' checks a STANDBY holds by design stand down on it; the
 * slice built from the BACKUP store; and SHOW CHECK's fixes held on a STANDBY (X20).
 */
type Over = DeepPartial<ShowCtx>;
const def = (id: string) => {
  const d = SHOW_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
const ctxOf = (b: Partial<ShowBackup>, ...overs: Over[]) => showCtx({ backup: fxBackup(b) }, ...overs);
function check(id: string, c: ShowCtx): RawFinding | Skip | null | 'gated' {
  const d = def(id);
  return d.gate(c) ? d.run(c) : 'gated';
}
function finding(id: string, c: ShowCtx): RawFinding & { sev: string } {
  const r = check(id, c);
  if (r === null || r === 'gated' || isSkip(r)) throw new Error(`${id} found nothing: ${JSON.stringify(r)}`);
  return { ...r, sev: r.severity ?? def(id).severity };
}

/** the MAIN's side of a pair, LIVE, its BACKUP heard, armed and in step */
const MAIN_LIVE: Partial<ShowBackup> = { role: 'live', designation: 'MAIN', peerRole: 'standby', peerArmed: true };
const AT = Date.UTC(2026, 9, 23, 21, 14, 7);
const hhmm = (ms: number) => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

/** one scene per branch: [check, the slice, the detail it says, its severity] */
const SCENES: [string, Partial<ShowBackup>, string, string][] = [
  ['backup-two-live', { ...MAIN_LIVE, peerRole: 'live', twoLive: true }, 'Both computers say LIVE — outputs go out twice and two StruKtures may talk to the players. The one with the older term stands down as soon as the two hear each other — at the same term, the BACKUP; check the network between them.', 'problem'],
  ['backup-two-live', { nobodyLive: true, peerRole: 'standby' }, 'Neither computer is LIVE — nothing sends the show. TAKE OVER on the one that should run it.', 'problem'],
  ['backup-two-live', { role: 'ambiguous', designation: 'MAIN', peerHeard: false, nobodyLive: true, paired: false }, 'This computer is not LIVE and cannot hear the other computer: the BACKUP may have taken over, or nothing sends the show. Check the network between them; TAKE OVER here only if the other computer is not running the show.', 'problem'],
  ['backup-version', { compat: 'refused', armed: false, schemaThere: 10 }, 'The two computers run different StruKture releases (schema 9 here, 10 there): nothing is copied and this computer never takes over by itself. Install the same release on both.', 'problem'],
  ['backup-version', { compat: 'warn', buildThere: '159' }, 'The two computers run different builds of 0.43.0 (160 here, 159 there): the show is copied, but they may play it a little differently. Install one build on both.', 'warning'],
  ['backup-not-armed', { armed: false, armWhyNot: 'not-in-sync' }, 'If the LIVE computer stopped now, this computer would NOT take over: never in step for 10 s.', 'problem'],
  ['backup-not-armed', { armed: false, armWhyNot: 'show-changed' }, 'If the LIVE computer stopped now, this computer would NOT take over: the show changed on the MAIN.', 'problem'],
  ['backup-not-armed', { armed: false, armWhyNot: '', inSync: true }, 'If the LIVE computer stopped now, this computer would NOT take over: it has not been in step for 10 s yet.', 'problem'],
  ['backup-not-armed', { ...MAIN_LIVE, peerArmed: false, peerNotArmedWhy: 'copying' }, 'If this computer stopped now, the BACKUP would NOT take over: it is still copying the show.', 'problem'],
  ['backup-veto', { watch: 'vetoed', veto: 'main-heard' }, 'The MAIN went quiet but this computer did not take over: it still hears the MAIN on the show network — only the link between the two computers is down.', 'problem'],
  ['backup-veto', { watch: 'vetoed', veto: 'deaf' }, 'The MAIN went quiet but this computer did not take over: it hears nothing of the show network — its own cable or firewall. Only what does not come from the MAIN counts here: the players and mixers on DJ Link and the programs that send this computer OSC or Art-Net timecode — never the MAIN\'s own traffic, nor Ableton Link.', 'problem'],
  ['backup-peer-silent', { ...MAIN_LIVE, peerHeard: false, paired: false, peerSilentSec: 12 }, 'The BACKUP has not been heard for 12 s — if this computer fails now, nothing takes over.', 'problem'],
  ['backup-peer-silent', { peerHeard: false, paired: false, peerSilentSec: 12, watch: 'vetoed' }, 'The LIVE computer has not been heard for 12 s and this computer did not take over (see BACKUP above).', 'warning'],
  ['backup-not-in-sync', { revCopy: 470, songsMissing: 3 }, 'This computer is 12 changes behind and 3 songs are still copying — it would take over with an older show.', 'warning'],
  ['backup-not-in-sync', { ...MAIN_LIVE, revCopy: 470, songsMissing: 3 }, 'The BACKUP is 12 changes behind and 3 songs are still copying — it would take over with an older show.', 'warning'],
  ['backup-not-in-sync', { revCopy: 470, behindSec: 75, peerPlaying: true }, 'This computer is 12 changes behind — it would take over with an older show. It has been behind for 75 s while the LIVE computer plays.', 'problem'],
  ['backup-not-paired', { paired: false, peerHeard: false, pairedThisSession: false }, 'BACKUP is on but this computer is not paired — the other computer needs the same pair token (Settings › BACKUP › SET TOKEN).', 'warning'],
  ['backup-not-paired', { paired: false, peerHeard: false, pairedThisSession: false, publicNetwork: true }, 'BACKUP is on but this computer is not paired — the other computer needs the same pair token (Settings › BACKUP › SET TOKEN). Windows also calls a network of this computer Public: unless StruKture is allowed on public networks, the firewall lets nothing of the other computer through there — make it Private, or allow StruKture on public networks.', 'warning'],
  ['backup-not-paired', { paired: false, pairedThisSession: false, refusal: 'busy' }, 'A third computer has the pair token: only one pair works — make a NEW TOKEN.', 'warning'],
  ['backup-not-listening', { listenCode: 'port-in-use', listening: false }, 'BACKUP cannot listen on port 47950 — another program has it. Close it, or pick another port on both computers (Settings › BACKUP › Port).', 'warning'],
  ['backup-not-listening', { publicAdapters: ['Ethernet 2'] }, 'Windows calls this network Public and the heartbeat does not come through: the firewall blocks what the other computer sends there unless StruKture is allowed on public networks — make it Private, or allow StruKture on public networks (Ethernet 2).', 'warning'],
  ['backup-page-rate', { ...MAIN_LIVE, peerPageHz: 1 }, 'The BACKUP\'s page runs at 1 frame a second (minimised or asleep) — keep its window open and the computer plugged in.', 'warning'],
  ['backup-page-rate', { ...MAIN_LIVE, peerPageHidden: true }, 'The BACKUP\'s window hit an error and is hidden — it still follows; reload it when the show allows.', 'warning'],
  ['backup-took-over', { role: 'live', peerRole: '', peerHeard: false, lastTakeover: { atWallMs: AT, cause: 'quiet' } }, `This computer took over at ${hhmm(AT)} — the MAIN went quiet. The show runs from here now; RECLAIM on the MAIN hands it back once it is in step.`, 'warning'],
  ['backup-no-witness', { noWitness: true }, 'This rig gives this computer nothing on the show network but the MAIN itself to tell a dead MAIN from a broken link — no player or mixer on DJ Link, no program sending it OSC or Art-Net timecode (Ableton Link does not count). Add a direct cable between the two computers as a second path.', 'info'],
  ['backup-local-outputs', { ...MAIN_LIVE, localOutputs: ['music', 'ltc-card', 'midi-usb'] }, 'The music, LTC on a sound card and MIDI over USB leave each computer on its own cables: at a takeover they come from the other computer, and a computer that lost only its network keeps sending them. Use a hardware A/B switch, or carry them from one computer only.', 'info'],
  ['backup-local-outputs', { ...MAIN_LIVE, localOutputs: ['music'] }, 'The music leaves each computer on its own cables: at a takeover it comes from the other computer, and a computer that lost only its network keeps sending it. Use a hardware A/B switch, or carry it from one computer only.', 'info'],
  ['backup-analysis-differs', { analysisDiffers: 3 }, '3 songs have an analysis of their own on this computer that differs from the MAIN\'s — while BACKUP is on the MAIN\'s plays here (Backup\\analysis), so nothing moves.', 'info'],
  ['backup-standby', {}, 'This computer is STANDBY: its outputs are held silent (12 044 OSC, 3 120 DMX held) and it follows the LIVE computer; it takes over after about 3 s of quiet.', 'info'],
];

const TABS: string[] = SETTINGS_TABS.map(([v]) => v);
function expectShape(id: string, f: RawFinding): void {
  expect(f.detail.length, `${id}: ${f.detail}`).toBeGreaterThanOrEqual(40);
  expect(f.detail, id).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  expect(f.fix, id).not.toBeNull();
  const fix = f.fix!;
  expect(fix.label, id).toBe(fix.label.toUpperCase());
  expect(fix.label, id).toBe('OPEN SETTINGS › BACKUP');
  expect(fix.help.length, id).toBeGreaterThanOrEqual(30);
  expect(isGenericHelp(fix.help), id).toBe(false);
  expect(fix.act, id).toBeUndefined();                       // no fix ever takes over
  expect(TABS, id).toContain(fix.show?.settings);
  for (const s of f.subjects ?? []) expect(s.id, id).toMatch(/^[a-z]+:.+/);
}

describe('SHOW CHECK › BACKUP: the registry', () => {
  it('14 checks, first in the registry; one area, one fix, ids in order', () => {
    expect(BACKUP_CHECKS).toHaveLength(14);
    expect(SHOW_CHECKS.slice(0, 14)).toEqual(BACKUP_CHECKS);
    expect(BACKUP_CHECKS.map((d) => d.id)).toEqual(['backup-two-live', 'backup-version', 'backup-not-armed', 'backup-veto', 'backup-peer-silent', 'backup-not-in-sync',
      'backup-not-paired', 'backup-not-listening', 'backup-page-rate', 'backup-took-over', 'backup-no-witness', 'backup-local-outputs', 'backup-analysis-differs', 'backup-standby']);
    for (const d of BACKUP_CHECKS) expect([d.id, d.area, d.reads.includes('machine')]).toEqual([d.id, 'BACKUP', true]);
  });

  it('BACKUP off: every gate is false — the fresh show, a browser, the host never asked', () => {
    for (const c of [showCtx(), showCtx({ native: false, backup: fxBackup() }), showCtx({ backup: { ...fxBackup(), on: false } })]) {
      for (const d of BACKUP_CHECKS) expect([d.id, d.gate(c)]).toEqual([d.id, false]);
    }
  });

  it('a pair in step reads OK: only the STANDBY note on the BACKUP, nothing on the MAIN', () => {
    const standby = evaluateShowChecks(BACKUP_CHECKS, ctxOf({}), { mem: new Map(), acks: {} });
    expect(standby.items.map((i) => [i.id, i.state])).toEqual([['backup-standby', 'note']]);
    expect(verdictOf(standby.items)).toBe('OK');
    const live = evaluateShowChecks(BACKUP_CHECKS, ctxOf(MAIN_LIVE), { mem: new Map(), acks: {} });
    expect(live.items).toEqual([]);
  });
});

describe('SHOW CHECK › BACKUP: each check on its scene', () => {
  for (const [id, b, detail, sev] of SCENES) {
    it(`${id}: ${detail.slice(0, 60)}…`, () => {
      const f = finding(id, ctxOf(b));
      expect(f.detail).toBe(detail);
      expect(f.sev).toBe(sev);
      expectShape(id, f);
      // never the other computer's name, never an address
      expect(f.detail).not.toMatch(/STAGE-|192\.168\.|169\.254\./);
    });
  }

  it('each stays quiet on a pair in step', () => {
    for (const id of new Set(SCENES.map((s) => s[0]))) {
      if (id === 'backup-standby') continue;
      for (const b of [{}, MAIN_LIVE]) {
        const r = check(id, ctxOf(b));
        expect([id, r === null || r === 'gated']).toEqual([id, true]);
      }
    }
  });

  it('not armed only 30 s into a pairing, never over a refused version; not paired leaves a lost pair to peer-silent', () => {
    expect(check('backup-not-armed', ctxOf({ armed: false, pairedForSec: 12 }))).toBeNull();
    expect(check('backup-not-armed', ctxOf({ armed: false, compat: 'refused' }))).toBeNull();
    expect(def('backup-not-paired').suppressedBy).toEqual(['backup-peer-silent', 'backup-not-listening']);
    expect(check('backup-peer-silent', ctxOf({ pairedThisSession: false, paired: false, peerHeard: false }))).toBe('gated');
  });

  it('the graces: nobody LIVE and the pairing get 10 s, two LIVE 2 s; the took-over warning names its takeover', () => {
    const g = def('backup-two-live').graceMs as (f: RawFinding) => number;
    expect(g({ reason: 'two', detail: '', fix: null })).toBe(2000);
    expect(g({ reason: 'nobody', detail: '', fix: null })).toBe(10000);
    expect(def('backup-not-paired').graceMs).toBe(10000);
    expect(def('backup-peer-silent').graceMs).toBe(10000);
    const f = finding('backup-took-over', ctxOf({ role: 'live', lastTakeover: { atWallMs: AT, cause: 'page' } }));
    expect(f.subjects).toEqual([{ id: `takeover:${AT}`, label: `TOOK OVER ${hhmm(AT)}` }]);
    expect(f.detail).toContain('the MAIN\'s window stopped while it played');
    // [0.43.0 review, 52]: a lost show is only a LIVE page that reloaded with none open (File › New is the operator's)
    expect(finding('backup-took-over', ctxOf({ role: 'live', lastTakeover: { atWallMs: AT, cause: 'showLost' } })).detail).toContain('the MAIN\'s window reloaded with no show open while it played');
    const main = finding('backup-took-over', ctxOf({ role: 'live', designation: 'MAIN', lastTakeover: { atWallMs: AT, cause: 'bye' } }));
    expect(main.detail).toBe(`This computer took over at ${hhmm(AT)} — the BACKUP quit. The show runs from here now, as it should; the BACKUP stands by again once it is back.`);
  });

  it('the veto\'s words are the LOG\'s, and the chip\'s for the four vetoes', () => {
    for (const v of ['main-heard', 'deaf', 'adapter-down', 'public']) expect(logVetoWords(v)).toBe(backupVetoWords(v));
    expect(backupVetoWords('main-heard', 'the BACKUP')).toContain('still hears the BACKUP');
  });
});

describe('the other areas on a STANDBY: what it holds by design is not judged there (Q10)', () => {
  const STAND_DOWN = ['tc-ltc-out-dead', 'tc-mtc-out', 'tc-artnet-out', 'tc-out-in-sync', 'out-osc-unreachable', 'out-dmx', 'out-app-not-reaching', 'sys-ui-stall',
    'out-lightact-play-address', 'out-lightact-api-timelines', 'out-lightact-sync-lock', 'arena-live-off', 'notch-live-not-reading', 'unreal-live-not-reading', 'ds-not-joined'];
  /** a show using every one of them */
  const BUSY: Over = {
    S: { tcOutOn: true, mtcOut: 'Port A', anTcOut: true, anHost: '127.0.0.1', dests: [{ on: true, name: 'Wall', host: '192.168.1.40', port: '9000' }] },
    ds: { on: true, join: true },
    routes: { all: [...factoryRoutes(), fxRoute({ kind: 'OSC', target: 'Wall' }), fxRoute({ kind: 'DMX' })], apps: [fxApp({ preset: 'lightact', name: 'LightAct' })] },
    tc: { health: [{ id: 'ltc', name: 'LTC', what: 'LTC out', on: true, hidden: false, clock: 'page', measured: 'model', sync: 'ok', label: '', reason: '', badForMs: 0, realigns60: 0, lastRealign: '', reseeks60: 0 }] },
    integrations: { lightactApi: { none: ['song_fx0000000001'], several: [], confirm: [], cues: [], drives: false }, lightactLock: [{ appId: 'fx_app', name: 'LightAct', phase: 'lost', timeline: 'Song One', off: 0.4 }], arena: { connected: true, arranged: ['song_fx0000000001'] }, notch: { live: true }, unreal: { live: true } },
    decks: { snap: { state: 'listening', running: true, enabled: true, joined: false, devices: 2, decks: [] } },
    machine: { streamedMs: 60_000 },
  };

  it('in use on a LIVE computer, or with BACKUP off — and none of them on a STANDBY', () => {
    const live = showCtx(BUSY, { backup: fxBackup(MAIN_LIVE) });
    const off = showCtx(BUSY);
    const standby = showCtx(BUSY, { backup: fxBackup() });
    const finding = showCtx(BUSY, { backup: fxBackup({ role: 'boot' }) });
    for (const id of STAND_DOWN) {
      const d = def(id);
      expect([id, d.gate(off), d.gate(live)]).toEqual([id, true, true]);
      expect([id, d.gate(standby), d.gate(finding)]).toEqual([id, false, false]);
    }
    expect(backupStandsDown(standby)).toBe(true);
    expect(backupStandsDown(live)).toBe(false);
    expect(backupStandsDown(off)).toBe(false);
  });

  it('ds-adapter-down reads this computer\'s own adapter from the machine overlay while BACKUP is on', () => {
    const nets = { needs: { nets: [{ name: 'Ethernet 2', address: '192.168.1.21', up: true }] as never } };
    const ds: Over = { ds: { on: true, join: true, iface: '192.168.1.99' } };
    // the copied settings name the LIVE computer's adapter, which this one does not have: its own is up
    expect(finding('ds-adapter-down', showCtx(ds, nets)).detail).toContain('192.168.1.99');
    expect(check('ds-adapter-down', showCtx(ds, nets, { backup: fxBackup({ machineIface: '192.168.1.21' }) }))).toBeNull();
    expect(check('ds-adapter-down', showCtx(ds, nets, { backup: fxBackup({ machineIface: '' }) }))).toBe('gated');
    expect(finding('ds-adapter-down', showCtx(ds, nets, { backup: fxBackup({ machineIface: '192.168.1.50' }) })).detail).toContain('192.168.1.50');
  });
});

describe('the BACKUP slice from the BACKUP store (deriveBackup)', () => {
  const now = Date.UTC(2026, 9, 23, 21, 0, 0);
  const X = { now, versionHere: '0.43.0', buildHere: '160', schemaHere: 9, ownPageHz: 60, machineIface: null, localOutputs: ['music'] };
  const ready = (o: Partial<StandbyReadiness> = {}): StandbyReadiness => ({
    showId: 'show1', appliedRev: 470, complete: false, locked: true, transportErrMs: 4, songs: 18, songsReady: 15, current: { songId: null, ready: true, why: '' },
    missing: [], analysisDiffers: ['a', 'b'], stemsDiffer: [], files: { left: 3, bytesLeft: 712 * 1048576 }, devices: { audioOut: true, ltcOut: null, midiOut: null },
    deckSync: 'listening', waitingFull: false, pageHz: 60, ...o,
  });
  const view = (o: Partial<BackupView>): Pick<BackupView, 'native' | 'enabled' | 'status' | 'ownReadiness' | 'refusal' | 'behindSinceMs' | 'held'> => ({
    native: true, enabled: true, status: null, ownReadiness: null, refusal: '', behindSinceMs: null, held: { osc: 0, dmx: 0, timecode: 0, midi: 0 }, ...o,
  });

  it('BACKUP off, or no status yet: off, with this app\'s versions', () => {
    expect(deriveBackup(view({}), X)).toEqual({ ...emptyBackup(), native: true, versionHere: '0.43.0', buildHere: '160', schemaHere: 9, ownPageHz: 60 });
    expect(deriveBackup(view({ status: fakeStatus({ enabled: false }), enabled: false }), X).on).toBe(false);
    // the first switch-on's 3 s listen (X19), every output as it was: still off here
    expect(deriveBackup(view({ status: fakeStatus({ role: 'listen', designationSet: false }) }), X).on).toBe(false);
  });

  it('a STANDBY: its own copy, the LIVE computer heard and playing, no token, no address, no name', () => {
    const st = fakeStatus({
      role: 'standby', designation: 'BACKUP', epoch: 6, armed: true, armWhyNot: '', inSync: true, inSyncForMs: 42000, compat: 'same',
      peer: fakePeer({ designation: 'MAIN', role: 'live', host: 'STAGE-A', playing: true }), session: { up: true, sinceMs: now - 300_000, rttMs: 1, offsetMs: 0 },
      mirror: { showId: 'show1', rev: 482, appliedRev: 470, lagParts: 2, lastPartAgoMs: 100 },
      witness: { sources: [{ kind: 'beacon', isPeer: true, ageMs: 100 }, { kind: 'link', isPeer: false, ageMs: 100 }], artnetTc: '', showAdapters: [], sn: 1 },
    });
    const b = deriveBackup(view({ status: st, ownReadiness: ready(), behindSinceMs: now - 75_000, held: { osc: 10, dmx: 2, timecode: 3, midi: 1 } }), X);
    expect(b).toMatchObject({
      on: true, role: 'standby', designation: 'BACKUP', armed: true, inSyncForSec: 42, paired: true, pairedForSec: 300, peerRole: 'live', peerPlaying: true,
      revLive: 482, revCopy: 470, behindSec: 75, songsMissing: 3, bytesToGo: 712 * 1048576, analysisDiffers: 2, twoLive: false, nobodyLive: false,
      noWitness: true, held: { osc: 10, dmx: 2, timecode: 3, midi: 1 }, localOutputs: ['music'], peerNotArmedWhy: '',
    });
    expect(JSON.stringify(b)).not.toMatch(/STAGE-A|TEST-2345|192\.168\./);
    // a player heard in the last minute is a witness; the other computer's beacon and Ableton Link never are (X17)
    const heard = deriveBackup(view({ status: { ...st, witness: { ...st.witness, sources: [{ kind: 'djlink', isPeer: false, ageMs: 30_000 }] } } }), X);
    expect(heard.noWitness).toBe(false);
    // a third StruKture's DJ Link keep-alive is no independent witness either (it never counts against a deaf STANDBY)
    const strukture = deriveBackup(view({ status: { ...st, witness: { ...st.witness, sources: [{ kind: 'djlink-strukture', isPeer: false, ageMs: 1000 }] } } }), X);
    expect(strukture.noWitness).toBe(true);
  });

  it('the LIVE computer: the STANDBY\'s copy from its report, why it is not armed, two LIVE, its own takeover only at its own term', () => {
    const st = fakeStatus({
      role: 'live', designation: 'BACKUP', epoch: 8, peer: fakePeer({ designation: 'MAIN', role: 'standby', armed: false, readiness: ready() }),
      session: { up: true, sinceMs: now - 60_000, rttMs: 1, offsetMs: 0 }, mirror: { showId: 'show1', rev: 482, appliedRev: 0, lagParts: 0, lastPartAgoMs: null },
      lastTakeover: { atWallMs: now - 5000, cause: 'quiet', fromHost: 'STAGE-A', epoch: 8 },
    });
    const b = deriveBackup(view({ status: st }), X);
    expect(b).toMatchObject({ role: 'live', revLive: 482, revCopy: 470, songsMissing: 3, peerNotArmedWhy: 'copying', lastTakeover: { atWallMs: now - 5000, cause: 'quiet' } });
    expect(deriveBackup(view({ status: { ...st, epoch: 10 } }), X).lastTakeover).toBeNull();
    expect(deriveBackup(view({ status: { ...st, lastTakeover: { ...st.lastTakeover!, cause: 'forced' } } }), X).lastTakeover).toBeNull();
    expect(deriveBackup(view({ status: { ...st, peer: fakePeer({ role: 'live' }) } }), X).twoLive).toBe(true);
    expect(deriveBackup(view({ status: { ...st, role: 'standby', peer: fakePeer({ role: 'standby' }) } }), X).nobodyLive).toBe(true);
  });

  it('a Public network counts only while its own path passes no heartbeat and another path does: with StruKture allowed on it, another path quiet, or the other computer heard on none, it is not blamed [0.43.0 review, R3-P4, S4]', () => {
    const show = { local: '192.168.1.21', adapter: 'Ethernet 2', peer: '192.168.1.20', state: 'ok' as const, ageMs: 30 };
    const cable = { local: '169.254.10.2', adapter: 'Ethernet 3', peer: '169.254.10.1', state: 'ok' as const, ageMs: 30 };
    const quiet = <T,>(p: T) => ({ ...p, state: 'quiet' as const, ageMs: 4000 });
    const st = (publicAdapters: string[], paths: BackupPath[] | null) =>
      fakeStatus({ role: 'standby', designation: 'BACKUP', publicAdapters, peer: paths ? fakePeer({ designation: 'MAIN', role: 'live', paths }) : null });
    const named = (s: ReturnType<typeof st>) => deriveBackup(view({ status: s }), X).publicAdapters;
    // [S4] the other computer heard on no path (off, or its cable out): the Public network is not blamed - not paired
    // and peer-silent speak, and not paired names a Public network as a possible cause
    expect(named(st(['Ethernet 2'], [quiet(show), quiet(cable)]))).toEqual([]);
    expect(named(st(['Ethernet 2'], [quiet(show)]))).toEqual([]);
    expect(named(st(['Ethernet 2'], [{ ...show, state: 'quiet', ageMs: null }]))).toEqual([]);
    expect(deriveBackup(view({ status: st(['Ethernet 2'], [quiet(show)]) }), X).publicNetwork).toBe(true);
    // [0.45.0] the pair's TCP session heard within the limit counts: a lone Public network that passes the session but not
    // the heartbeat is named; a stale session, or one that is down, is not
    const withTcp = (tcpAgoMs: number, up: boolean) => {
      const s0 = { ...st(['Ethernet 2'], [{ ...show, state: 'quiet' as const, ageMs: null }]), session: { up, sinceMs: 5000, rttMs: 2, offsetMs: 0 } };
      return { ...s0, peer: { ...s0.peer!, tcpAgoMs } };
    };
    expect(named(withTcp(200, true))).toEqual(['Ethernet 2']);
    expect(named(withTcp(4000, true))).toEqual([]);
    expect(named(withTcp(200, false))).toEqual([]);
    expect(deriveBackup(view({ status: st([], [quiet(show)]) }), X).publicNetwork).toBe(false);
    // a routed path that carries is another path too
    expect(named(st(['Ethernet 2'], [quiet(show), { local: '', adapter: 'routed', peer: '10.2.0.5', state: 'ok', ageMs: 30 }]))).toEqual(['Ethernet 2']);
    // StruKture allowed on the Public network: every path passes
    expect(named(st(['Ethernet 2'], [show, cable]))).toEqual([]);
    // a Public cable that passes while the Private show network is quiet (a switch reboot): not the Public one's doing
    expect(named(st(['Ethernet 3'], [quiet(show), cable]))).toEqual([]);
    // its own path quiet, or one that never carried (native keeps that one QUIET, ageMs null, on a Public adapter only): named
    expect(named(st(['Ethernet 2'], [quiet(show), cable]))).toEqual(['Ethernet 2']);
    expect(named(st(['Ethernet 3'], [show, { ...cable, state: 'quiet', ageMs: null }]))).toEqual(['Ethernet 3']);
    // one of its paths passes (a cross pair beside it not yet left out): it lets the heartbeat through
    expect(named(st(['Ethernet 3'], [show, cable, { ...cable, peer: '169.254.20.1', state: 'quiet', ageMs: null }]))).toEqual([]);
    // a Public adapter that carries no path does not carry the pair
    expect(named(st(['Ethernet 4'], [quiet(show)]))).toEqual([]);
    expect(named(st(['Ethernet 2'], null))).toEqual([]);
    const ctx = (s: ReturnType<typeof st>) => showCtx({ backup: deriveBackup(view({ status: s }), X) });
    const notListening = BACKUP_CHECKS.find((d) => d.id === 'backup-not-listening')!;
    expect(notListening.run(ctx(st(['Ethernet 3'], [quiet(show), cable])))).toBeNull();
    expect(notListening.run(ctx(st(['Ethernet 2'], [quiet(show), cable])))).toMatchObject({ reason: 'public', detail: expect.stringContaining('public networks (Ethernet 2).') });
    // [S4] heard on no path: not-listening says nothing of Public (it listens), not paired names Public as a possible cause
    const lone = fakeStatus({ role: 'standby', designation: 'BACKUP', publicAdapters: ['Ethernet 2'], peer: null, session: { up: false, sinceMs: null, rttMs: null, offsetMs: null } });
    expect(notListening.run(ctx(lone))).toBeNull();
    const notPaired = BACKUP_CHECKS.find((d) => d.id === 'backup-not-paired')!;
    expect(notPaired.run(ctx(lone))).toMatchObject({ reason: 'none', detail: expect.stringContaining('Windows also calls a network of this computer Public') });
    expect(notPaired.run(ctx({ ...lone, publicAdapters: [] }))).toMatchObject({ detail: expect.not.stringContaining('Public') });
  });

  it('local outputs: the music, LTC out, MIDI routes and MTC out', () => {
    expect(backupLocalOutputs(showCtx())).toEqual(['music']);
    expect(backupLocalOutputs(showCtx({ S: { tcOutOn: true, mtcOut: 'Port A' }, routes: { all: [...factoryRoutes(), fxRoute({ kind: 'MIDI' })] } }))).toEqual(['music', 'ltc-card', 'midi-usb']);
    expect(backupLocalOutputs(showCtx({ S: { cueMidiOn: true } }))).toEqual(['music', 'midi-usb']);   // CUE OUT's notes [0.64.0]
  });

  it('the area line: which computer is LIVE, the other armed or not, the change the copy is at — no names', () => {
    const line = (b: Partial<ShowBackup>) => AREA_SUMMARIES(ctxOf(b)).find((l) => l.area === 'BACKUP')!.what;
    expect(AREA_SUMMARIES(showCtx())[0]).toEqual({ area: 'BACKUP', what: null });
    expect(line(MAIN_LIVE)).toBe('this computer LIVE · the other computer armed · in step at change 482');
    expect(line({})).toBe('this computer STANDBY, armed · the other computer LIVE · in step at change 482');
    expect(line({ armed: false, revCopy: 470 })).toBe('this computer STANDBY, not armed · the other computer LIVE');
    expect(line({ role: 'boot' })).toBe('this computer finding the other computer');
  });
});

describe('the reader: the pair from the BACKUP store, and SHOW CHECK kept in step with it', () => {
  afterEach(() => {
    resetShowContextForTest(); resetBackupStoreForTest(); resetBackupGateForTest(); uninstallBackupHost();
    setShowCheckStandby(false); useShowCheck.setState({ acks: {}, report: null });
  });

  it('reads BACKUP as the store holds it; SHOW CHECK holds its fixes while STANDBY; an ACKNOWLEDGE of a takeover reaches the chip', async () => {
    installBackupHost({ role: 'standby', designation: 'BACKUP', epoch: 6 });
    applyBackupStatus(fakeStatus({ role: 'standby', designation: 'BACKUP', epoch: 6, compat: 'same', peer: fakePeer({ designation: 'MAIN', role: 'live', host: 'STAGE-A' }), session: { up: true, sinceMs: Date.now() - 60_000, rttMs: 1, offsetMs: 0 } }));
    const c = await readShowContext({ deep: false, operator: false, hidden: false });
    expect(c.failed.machine).toBeUndefined();
    expect(c.backup).toMatchObject({ on: true, native: true, role: 'standby', designation: 'BACKUP', paired: true, peerRole: 'live', compat: 'same' });
    expect(JSON.stringify(c.backup)).not.toContain('STAGE-A');
    expect(useShowCheck.getState().standby).toBe(true);
    // the takeover: LIVE now, the SHOW CHECK fixes act again; its ACKNOWLEDGE (the item's key names the takeover) reaches the chip
    applyBackupStatus(fakeStatus({ role: 'live', designation: 'BACKUP', epoch: 8, lastTakeover: { atWallMs: AT, cause: 'quiet', fromHost: 'STAGE-A', epoch: 8 } }));
    expect(useShowCheck.getState().standby).toBe(false);
    expect(useBackup.getState().chip.text).toMatch(/^LIVE · TOOK OVER /);
    useShowCheck.setState({ acks: { [`backup-took-over|warning|takeover:${AT}`]: true } });
    expect(useBackup.getState().tookOverAckedAt).toBe(AT);
    expect(useBackup.getState().chip.text).not.toMatch(/TOOK OVER/);
  });

  it('outside the desktop app the pair is off and nothing is linked', async () => {
    const c = await readShowContext({ deep: false, operator: false, hidden: false });
    expect(c.backup).toEqual(emptyBackup());
    applyBackupStatus(fakeStatus({ role: 'standby' }));
    expect(useShowCheck.getState().standby).toBe(false);
  });
});

describe('SHOW CHECK on a STANDBY only shows (X20)', () => {
  afterEach(() => { setShowCheckStandby(false); useShowCheck.setState({ report: null, chip: null, reportRev: 0, rev: 0 }); });
  const SAVE: ShowFix = { label: 'SAVE', help: 'Save the show to its file now.', act: 'save' };
  const VIEW: ShowFix = { label: 'OPEN SETTINGS › BACKUP', help: 'Opens Settings › BACKUP.', show: { settings: 'backup' } };
  const CONNECT: ShowFix = { label: 'CONNECT', help: 'Connect to Arena.', act: 'arena-connect', show: { panel: 'resolume' } };
  const AUTO: ShowFix = { label: 'ADAPTER AUTO', help: 'Set the adapter to AUTO.', act: 'decksync-adapter-auto', show: { panel: 'decksync' }, disabledWhilePlaying: 'Stop the transport first — it re-opens the DJ network.' };

  it('a fix that acts is held — its label stays, it does nothing, its hover says why — and comes back as it was', () => {
    const held = gateShowFix(AUTO, true);
    expect(held).toEqual({ label: 'ADAPTER AUTO', help: STANDBY_FIX_HELP, standby: AUTO });
    expect(held.act).toBeUndefined();
    expect(held.show).toBeUndefined();
    expect(held.disabledWhilePlaying).toBeUndefined();
    expect(gateShowFix(held, true)).toBe(held);
    expect(gateShowFix(held, false)).toBe(AUTO);
    // a view, and CONNECT to Arena, act as everywhere
    expect(gateShowFix(VIEW, true)).toBe(VIEW);
    expect(gateShowFix(CONNECT, true)).toBe(CONNECT);
    expect(gateShowFix(SAVE, false)).toBe(SAVE);
  });

  const report = (): ShowReport => ({
    verdict: 'NEEDS ATTENTION', checkedAt: 1, deep: false, durationMs: 1, passed: 0, notApplicable: 0, factoryRoutes: 0, app: '', platform: '', browser: false, hidden: false, show: 'Fixture', checked: [],
    items: [{ key: 'k', id: 'project-unsaved-autosave-off', area: 'PROJECT', severity: 'warning', title: 'Unsaved', detail: 'd', since: 1, state: 'counted', fix: SAVE, also: VIEW,
      subjects: [{ id: 'song:a', label: 'Song A', fix: AUTO }, { id: 'song:b', label: 'Song B' }] }],
    notChecked: [{ id: 'x', area: 'PROJECT', title: 'X', why: 'y', fix: CONNECT }],
  });

  it('the report as published: held on a STANDBY, given back when the computer is LIVE — the same report when nothing moves', () => {
    const r = report();
    expect(gateShowReport(r, false)).toBe(r);
    const held = gateShowReport(r, true);
    expect(held.items[0].fix).toEqual({ label: 'SAVE', help: STANDBY_FIX_HELP, standby: SAVE });
    expect(held.items[0].also).toBe(VIEW);
    expect(held.items[0].subjects[0].fix).toEqual({ label: 'ADAPTER AUTO', help: STANDBY_FIX_HELP, standby: AUTO });
    expect(held.items[0].subjects[1]).toBe(r.items[0].subjects[1]);
    expect(held.notChecked[0].fix).toBe(CONNECT);
    expect(gateShowReport(held, false)).toEqual(r);

    publishShowReport(r, null);
    expect(useShowCheck.getState().report).toBe(r);
    const rev = useShowCheck.getState().reportRev;
    setShowCheckStandby(true);
    expect(useShowCheck.getState().reportRev).toBe(rev + 1);
    expect(useShowCheck.getState().report!.items[0].fix!.act).toBeUndefined();
    // a run (or an ACKNOWLEDGE restating it) on the STANDBY publishes held fixes too
    publishShowReport(report(), null);
    expect(useShowCheck.getState().report!.items[0].fix!.standby).toEqual(SAVE);
    publishShowReport(useShowCheck.getState().report, null);
    expect(useShowCheck.getState().report!.items[0].fix!.standby).toEqual(SAVE);
    setShowCheckStandby(false);
    expect(useShowCheck.getState().report!.items[0].fix).toEqual(SAVE);
  });
});
