/**
 * BACKUP STRUKTURE [0.43.0] — the LIVE / STANDBY chip (§3.2): hidden while BACKUP is off; every state's words, tone, dot
 * and hover (a full sentence with no time in it), its aria-label and the live region; a status change re-renders the chip
 * alone (no readout of the top bar handed over, no frame — the SHOW CHECK chip's rule); the popover opens under it with
 * the role, the other computer, the readiness and TAKE OVER / RECLAIM on a STANDBY, and Escape (or a click outside)
 * closes it without reaching the keyboard's own Escape.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackupChip, resetTakeOverForTest, roleLine, takeOverPlan } from '@/shell/BackupChip';
import { deriveBackup } from '@/engine/showChecks/derive';
import { backupLogLine } from '@/engine/backupLog';
import { standbyStrip } from '@/engine/standbyPolicy';
import { TopBar } from '@/shell/TopBar';
import { useKeyboard } from '@/shell/useKeyboard';
import { applyBackupStatus, patchBackup, resetBackupStoreForTest, useBackup } from '@/engine/backupStore';
import type { BackupStatus, StandbyReadiness } from '@/engine/backupProtocol';
import { fakePeer, fakeStatus } from '@/test/backupTestKit';
import { registerDrawer, startTick } from '@/engine/tick';
import { useApp } from '@/store/app';
import { useProject } from '@/engine/projectStore';
import { pause, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { E, allSongData, setActiveSong, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { useShowCheck } from '@/engine/showCheckStore';

const calls = vi.hoisted(() => ({ refs: [] as [string, HTMLElement | null][], takeOver: [] as boolean[] }));
vi.mock('@/engine/tick', async (importOriginal) => {
  const m = await importOriginal<typeof import('@/engine/tick')>();
  return { ...m, registerRef: (key: Parameters<typeof m.registerRef>[0], el: HTMLElement | null) => { calls.refs.push([key, el]); m.registerRef(key, el); } };
});
vi.mock('@/engine/backupNative', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/engine/backupNative')>()),
  backupTakeOver: async (force: boolean) => { calls.takeOver.push(force); return { ok: true, phase: 'handover', atMono: 1 }; },
  perfAt: () => performance.now() + 300,
}));

let root: Root;
let host: HTMLDivElement;
const chip = () => host.querySelector<HTMLButtonElement>('.bkchip');
const pop = () => host.querySelector<HTMLElement>('.bkpop');

function readiness(o: Partial<StandbyReadiness> = {}): StandbyReadiness {
  return { showId: 'show-1', appliedRev: 482, complete: true, locked: true, transportErrMs: 4, songs: 18, songsReady: 18, current: { songId: 's1', ready: true, why: '' },
    missing: [], analysisDiffers: [], stemsDiffer: [], files: { left: 0, bytesLeft: 0 }, devices: { audioOut: true, ltcOut: null, midiOut: null }, deckSync: 'off',
    waitingFull: false, pageHz: 60, ...o };
}

/** the host's word: a STANDBY BACKUP, armed, the MAIN LIVE and heard (each state changes some of it) */
function say(o: Partial<BackupStatus> = {}, peer: Partial<NonNullable<BackupStatus['peer']>> | null = {}, own: StandbyReadiness | null = readiness()) {
  act(() => {
    applyBackupStatus(fakeStatus({
      enabled: true, role: 'standby', designation: 'BACKUP', epoch: 7, term: 3, watch: 'ok', armed: true, armedSinceMs: 1, armWhyNot: '', inSync: true, compat: 'same',
      peer: peer === null ? null : fakePeer({ designation: 'MAIN', host: 'MAIN-PC', role: 'live', armed: false, ...peer }),
      session: peer === null ? { up: false, sinceMs: null, rttMs: null, offsetMs: null } : { up: true, sinceMs: 1, rttMs: 1, offsetMs: 0 },
      mirror: { showId: 'show-1', rev: 482, appliedRev: 482, lagParts: 0, lastPartAgoMs: 100 },
      ...o,
    }));
    patchBackup({ ownReadiness: own, follower: { locked: true, errMs: 4 }, local: { ...useBackup.getState().local, pageHz: 60 } });
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  resetBackupStoreForTest();
  resetTakeOverForTest();
  calls.refs = []; calls.takeOver = [];
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  resetBackupStoreForTest();
  vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('the chip', () => {
  it('is hidden while BACKUP is off (or in a browser)', async () => {
    await act(async () => root.render(<BackupChip />));
    expect(chip()).toBeNull();
    say({ enabled: false, role: 'off' });
    expect(chip()).toBeNull();
  });

  it('says every state in its words, tone and dot, with a hover that never names a time', async () => {
    await act(async () => root.render(<BackupChip />));
    const at = new Date(2026, 9, 23, 21, 14).getTime();
    const states: [string, () => void, string, string, string | null, string][] = [
      ['boot', () => say({ role: 'boot', armed: false }, null, null), 'HELD · FINDING', 'idle', null, 'BACKUP holds this computer\'s outputs while it finds the other computer — a few seconds.'],
      ['ambiguous', () => say({ role: 'ambiguous', armed: false }, null, null), 'NOT LIVE · TAKE OVER?', 'bad', null, 'Nobody here is sure who is LIVE: the BACKUP may have taken over and cannot be heard. Check the network; TAKE OVER (click) makes this computer LIVE.'],
      ['LIVE, armed BACKUP', () => say({ role: 'live', designation: 'MAIN' }, { designation: 'BACKUP', host: 'STAGE-B', role: 'standby', armed: true }, null), 'LIVE · BACKUP ARMED', 'ok', null, 'This computer runs the show. STAGE-B stands by, in step, and takes over if this one goes quiet for 3 s.'],
      ['LIVE, BACKUP not armed', () => say({ role: 'live', designation: 'MAIN' }, { designation: 'BACKUP', host: 'STAGE-B', role: 'standby', armed: false }, null), 'LIVE · BACKUP NOT ARMED', 'warn', null, 'STAGE-B stands by but would not take over yet: it has not reported yet. Click for the list.'],
      ['LIVE, no BACKUP', () => say({ role: 'live', designation: 'MAIN' }, null, null), 'LIVE · NO BACKUP', 'warn', null, 'BACKUP is on but no backup computer is heard. If this computer stops, nothing takes over.'],
      ['LIVE after a takeover', () => say({ role: 'live', lastTakeover: { atWallMs: at, cause: 'quiet', fromHost: 'MAIN-PC', epoch: 7 } }, { role: 'standby', heard: false }, null), 'LIVE · TOOK OVER 21:14', 'warn', null, 'This computer took over from MAIN-PC (it went quiet). RECLAIM on MAIN-PC once it is back and in step.'],
      ['STANDBY, armed', () => say(), 'STANDBY · ARMED', 'idle', 'ok', 'Outputs held silent. MAIN-PC is LIVE; this computer follows it and takes over after 3 s of quiet.'],
      ['STANDBY, copying', () => say({ armed: false, armWhyNot: 'not-in-sync', inSync: false }, {}, readiness({ songsReady: 15, files: { left: 3, bytesLeft: 9 } })), 'STANDBY · COPYING 15/18', 'idle', 'warn', 'Outputs held silent. Copying the show from MAIN-PC: 3 songs to go.'],
      ['STANDBY, not armed', () => say({ armed: false, armWhyNot: 'never-live', inSync: false }), 'STANDBY · NOT ARMED', 'warn', null, 'Outputs held silent. It would NOT take over yet: it has not heard the LIVE computer this session.'],
      ['QUIET', () => say({ watch: 'quiet', quietMs: 1800, limitMs: 3000 }), 'QUIET 1.2 s', 'warn', 'warn', 'MAIN-PC is not heard. At 3 s of quiet this computer takes over.'],
      ['vetoed', () => say({ watch: 'vetoed', veto: 'public' }), 'NOT TAKING OVER', 'bad', null, 'MAIN-PC is quiet but this computer does not take over: Windows moved its network to Public, and nothing from the MAIN has come through it since. TAKE OVER by hand if the show must go on from here.'],
      ['handover', () => say({ watch: 'handover' }), 'HANDOVER…', 'warn', null, 'The show changes computer at an agreed instant 0.3 s from the click.'],
      ['two LIVE', () => say({ role: 'live' }, { role: 'live' }, null), 'TWO LIVE', 'bad', null, 'Both computers say LIVE — outputs go out twice. The one with the older term stands down as soon as the two hear each other — at the same term, the BACKUP; check the network between them.'],
    ];
    for (const [name, set, text, tone, dot, help] of states) {
      act(() => resetBackupStoreForTest());
      set();
      const c = chip()!;
      expect([name, c.textContent, c.className, c.querySelector('.dot')?.className ?? null, c.getAttribute('data-help')])
        .toEqual([name, text, `bkchip ${tone}`, dot ? `dot ${dot}${name === 'QUIET' ? ' pulse' : ''}` : null, help]);
      expect(c.getAttribute('aria-label')).toBe(`BACKUP: ${text}`);
      expect(c.getAttribute('data-help-title')).toBe('BACKUP');
      // no running time in the hover (the countdown is the chip's own words): it is never stale
      const countdown = /(\d+\.\d) s$/.exec(text)?.[1];
      if (countdown) expect(help).not.toContain(countdown);
    }
    // the live region says the state, never the countdown (it would speak ten times a second)
    say({ watch: 'quiet', quietMs: 900, limitMs: 3000 });
    expect(host.querySelector('.bkchip-live')!.textContent).toBe('QUIET');
    expect(host.querySelector('.bkchip-live')!.getAttribute('aria-live')).toBe('polite');
    say();
    expect(host.querySelector('.bkchip-live')!.textContent).toBe('STANDBY · ARMED');
  });

  it('[0.43.0 review, 56] the Versions line\'s hover says what wire::compare does: another release or build copies, with a warning', () => {
    say({ compat: 'warn' }, { version: '0.43.1', build: '161' });
    const versions = useBackup.getState().readiness.find((r) => r.key === 'versions')!;
    expect(versions.text).toBe('MAIN-PC runs 0.43.1 build 161 — the show is copied, but install one build on both');
    expect(versions.help).toBe('Both computers should run one StruKture build. Another release or build copies the show and arms, with a warning; a StruKture whose data formats differ (the show file, the analysis cache, the routing evaluator, the lanes feed or the BACKUP protocol) copies nothing and never takes over by itself.');
  });

  it('[0.43.0 review, 55] an AMBIGUOUS MAIN is told to press its own button, RECLAIM — the chip, the panel strip and the LOG', async () => {
    await act(async () => root.render(<BackupChip />));
    say({ role: 'ambiguous', designation: 'MAIN', armed: false }, null, null);
    const v = useBackup.getState();
    const word = takeOverPlan(v).word;
    expect(word).toBe('RECLAIM');
    expect(chip()!.getAttribute('data-help')).toBe('Nobody here is sure who is LIVE: the BACKUP may have taken over and cannot be heard. Check the network; RECLAIM (click) makes this computer LIVE.');
    expect(standbyStrip('ambiguous', 'STAGE-B')).toContain(`; ${word} (Settings › BACKUP) makes this computer LIVE`);
    expect(backupLogLine({ code: 'boot-ambiguous', level: 'warn', why: 'peer-was-armed' }, { host: 'STAGE-B', designation: 'MAIN' })!.msg).toContain(`or press ${word} (Settings › BACKUP)`);
    expect(`${chip()!.getAttribute('data-help')} ${standbyStrip('ambiguous', 'STAGE-B')}`).not.toContain('TAKE OVER');
  });

  it('[0.43.0 review, 57] QUIET promises a takeover only when one would come: not on an unarmed STANDBY, not while a veto stands', async () => {
    await act(async () => root.render(<BackupChip />));
    say({ watch: 'quiet', quietMs: 1800, limitMs: 3000, armed: false, armedSinceMs: null, armWhyNot: 'not-in-sync', inSync: false });
    expect([chip()!.textContent, chip()!.className, chip()!.getAttribute('data-help')]).toEqual(['QUIET · NOT ARMED', 'bkchip bad',
      'MAIN-PC is not heard. This computer is not armed, so it does not take over by itself — TAKE OVER by hand if the show must go on from here.']);
    act(() => resetBackupStoreForTest());
    say({ watch: 'quiet', quietMs: 1800, limitMs: 3000, veto: 'main-heard' });
    expect([chip()!.textContent, chip()!.getAttribute('data-help')]).toEqual(['QUIET 1.2 s',
      'MAIN-PC is not heard. This computer does not take over while it still hears the MAIN on the show network — only the link between the two computers is down; it takes over the moment that clears.']);
  });

  it('[0.43.0 review, 22] a STANDBY disarmed by a new pair token says so — never "BACKUP is off" while BACKUP is on', async () => {
    await act(async () => root.render(<BackupChip />));
    say({ armed: false, armedSinceMs: null, armWhyNot: 'token', inSync: false });
    expect(chip()!.getAttribute('data-help')).toBe('Outputs held silent. It would NOT take over yet: the pair token changed.');
    expect(useBackup.getState().readiness.find((r) => r.key === 'armed')!.text).toBe('Not armed — the pair token changed');
  });

  it('[0.43.0 review, 20] says TOOK OVER only for a takeover the STANDBY made by itself — the ones SHOW CHECK asks to ACKNOWLEDGE — and on the MAIN names no RECLAIM', async () => {
    await act(async () => root.render(<BackupChip />));
    const at = new Date(2026, 9, 23, 21, 14).getTime();
    const x = { now: at, versionHere: '0.43.0', buildHere: '160', schemaHere: 9, ownPageHz: 60, machineIface: null, localOutputs: [] };
    // RECLAIM twice on an AMBIGUOUS MAIN (the host keeps it as a forced takeover): the BACKUP pairs and arms — the chip says so
    act(() => resetBackupStoreForTest());
    say({ role: 'live', designation: 'MAIN', lastTakeover: { atWallMs: at, cause: 'forced', fromHost: 'STAGE-B', epoch: 7 } }, { designation: 'BACKUP', host: 'STAGE-B', role: 'standby', armed: true }, null);
    expect(chip()!.textContent).toBe('LIVE · BACKUP ARMED');
    expect(roleLine(useBackup.getState()).text).toBe('LIVE · term 3');
    // the MAIN took over by itself (it stood by after the BACKUP had the show): the BACKUP stands by again, nothing to RECLAIM there
    act(() => resetBackupStoreForTest());
    say({ role: 'live', designation: 'MAIN', lastTakeover: { atWallMs: at, cause: 'quiet', fromHost: 'STAGE-B', epoch: 7 } }, { designation: 'BACKUP', host: 'STAGE-B', role: 'standby', heard: false }, null);
    expect([chip()!.textContent, chip()!.getAttribute('data-help')]).toEqual(['LIVE · TOOK OVER 21:14', 'This computer took over from STAGE-B (it went quiet). STAGE-B stands by again once it is back.']);
    // the chip and SHOW CHECK agree on every cause: TOOK OVER shows exactly while SHOW CHECK has a takeover to ACKNOWLEDGE
    for (const cause of ['quiet', 'page', 'showLost', 'link', 'bye', 'forced', 'handover', 'handoverFailed', 'boot', 'enable']) {
      act(() => resetBackupStoreForTest());
      say({ role: 'live', lastTakeover: { atWallMs: at, cause, fromHost: 'MAIN-PC', epoch: 7 } }, { role: 'standby', heard: false }, null);
      const v = useBackup.getState();
      expect([cause, chip()!.textContent!.startsWith('LIVE · TOOK OVER'), roleLine(v).text.startsWith('LIVE · TOOK OVER')])
        .toEqual([cause, deriveBackup(v, x).lastTakeover !== null, deriveBackup(v, x).lastTakeover !== null]);
    }
  });
});

describe('the popover', () => {
  function Harness() { useKeyboard(); return <BackupChip version="0.43.0" />; }

  it('opens under the chip with the role, the other computer, five readiness lines and TAKE OVER; Escape closes it alone', async () => {
    say({}, {}, readiness());
    await act(async () => root.render(<Harness />));
    act(() => { chip()!.click(); });
    const p = pop()!;
    expect(p.getAttribute('role')).toBe('dialog');
    expect(p.getAttribute('aria-label')).toBe('BACKUP');
    expect(chip()!.getAttribute('aria-expanded')).toBe('true');
    expect(p.textContent).toContain('BACKUP · STANDBY · ARMED');
    expect(p.textContent).toContain('MAIN-PC · MAIN · LIVE · StruKture 0.43.0 build 160');
    expect(p.querySelectorAll('.bkpop-ready')).toHaveLength(5);
    const btn = p.querySelector<HTMLButtonElement>('.bkpop-btn')!;
    expect(btn.textContent).toBe('TAKE OVER');
    // the keyboard's Escape (here: closing SET LIST) never sees the one that closes the popover
    useApp.setState({ drawer: true });
    act(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
    expect(pop()).toBeNull();
    expect(useApp.getState().drawer).toBe(true);
    useApp.setState({ drawer: false });
  });

  it('a click outside closes it; on the MAIN the button is RECLAIM, two clicks press it', async () => {
    say({ designation: 'MAIN' }, { designation: 'BACKUP', host: 'STAGE-B' });
    await act(async () => root.render(<Harness />));
    act(() => { chip()!.click(); });
    act(() => { document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true })); });
    expect(pop()).toBeNull();
    act(() => { chip()!.click(); });
    const btn = () => pop()!.querySelector<HTMLButtonElement>('.bkpop-btn')!;
    expect(btn().textContent).toBe('RECLAIM');
    expect(btn().getAttribute('data-help')).toContain('STAGE-B stands by at the same instant');
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000);
    act(() => { btn().click(); });
    expect(btn().textContent).toBe('RECLAIM — CLICK AGAIN TO CONFIRM');
    vi.spyOn(Date, 'now').mockReturnValue(1_800_000_001_000);
    act(() => { btn().click(); });
    await vi.waitFor(() => expect(calls.takeOver).toEqual([false]));
    await vi.waitFor(() => expect(btn().textContent).toMatch(/^RECLAIMING AT /));
    expect(btn().getAttribute('aria-disabled')).toBe('true');
  });

  it('on the LIVE computer: a note instead of the button; → Settings › BACKUP opens the tab', async () => {
    say({ role: 'live', designation: 'MAIN' }, { designation: 'BACKUP', role: 'standby', armed: true }, null);
    await act(async () => root.render(<Harness />));
    act(() => { chip()!.click(); });
    expect(pop()!.querySelector('.bkpop-btn')).toBeNull();
    expect(pop()!.querySelector('.bkpop-note')!.textContent).toBe('LIVE — TAKE OVER on the other computer hands the show over');
    act(() => { pop()!.querySelector<HTMLButtonElement>('.bkpop-link')!.click(); });
    await vi.waitFor(() => expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'backup' }));
    useApp.getState().openSettings(false);
  });
});

// ---------- the top bar's rule ----------

function analysis(): Analysis {
  const c = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: Array.from({ length: 60 }, (_, i) => i / 2), downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c }, flux: c, wpk: c, pitchData: c,
    events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], sections: [{ start: 0, end: 30, name: 'Song', e: 0.5, color: '#fff' }], bassNotes: [] } as Analysis;
}

describe('in the top bar', () => {
  let pending: FrameRequestCallback | null = null;
  let stop: (() => void) | null = null;
  let wallMs = 1000;
  let ran: string[] = [];
  const frame = () => { wallMs += 16; const cb = pending; pending = null; cb?.(wallMs); };
  const step = async (fn: () => unknown) => { await act(async () => { await fn(); }); frame(); };

  it('first in the right-hand group; a status change re-renders the chip alone: no readout handed over, no frame', async () => {
    vi.spyOn(performance, 'now').mockImplementation(() => wallMs);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
    allSongData().clear(); useApp.setState({ songs: [], activeSong: 0 });
    useApp.getState().addSong({ id: 'bk-chip', name: 'Chip', dur: 30, bpm: 120, nEv: 0, source: '' });
    songDataFor('bk-chip').analysis = analysis(); setActiveSong('bk-chip'); setBuffer(null);
    useProject.setState({ started: true, name: 'show', path: '/show.struk', dirty: false });
    useApp.setState({ ready: true, addMenu: false, drawer: false });
    useShowCheck.setState({ report: null, chip: null, running: false, acks: {}, reportRev: 0, rev: 0 });
    useTransport.setState({ playing: false, dur: 30 }); seekTo(0);
    say();
    await act(async () => root.render(<TopBar />));
    expect(host.querySelector('.topright')!.firstElementChild!.classList.contains('bkwrap')).toBe(true);
    ran = [];
    for (const k of ['analysis', 'kf']) registerDrawer(k, () => { ran.push(k); });
    stop = startTick(); frame();
    ran = []; calls.refs = [];
    await step(() => say({ watch: 'quiet', quietMs: 600, limitMs: 3000 }));
    expect(chip()!.textContent).toBe('QUIET 2.4 s');
    await step(() => say({ watch: 'quiet', quietMs: 1200, limitMs: 3000 }));
    expect(chip()!.textContent).toBe('QUIET 1.8 s');
    await step(() => say());
    expect(chip()!.textContent).toBe('STANDBY · ARMED');
    expect(calls.refs).toEqual([]);
    expect(ran).toEqual([]);
    stop(); stop = null; pause();
    for (const k of ['analysis', 'kf']) registerDrawer(k, null);
    E.cues = [];
  });
});
