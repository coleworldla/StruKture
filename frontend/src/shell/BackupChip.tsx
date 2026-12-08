/**
 * BACKUP STRUKTURE [0.43.0] — the LIVE / STANDBY chip, first in the top bar (§3.2): its own component on the leaf store
 * alone (useBackup's `chip`, built in engine/backupStore.ts), hidden while BACKUP is off. A real button whose hover is a
 * full sentence with no time in it; a polite live region says each new state. A click opens the popover under it: the
 * role, the other computer, the first readiness lines, TAKE OVER / RECLAIM on a STANDBY and the way to Settings › BACKUP.
 * Escape or a click outside closes it.
 *
 * TAKE OVER / RECLAIM (§3.4) lives here because the popover and Settings › BACKUP › row 7 are one button: the plan (what
 * it says, whether it is the ANYWAY form or disabled and why), the two-click confirm (the second click 0.6 to 4 s after
 * the first; a double-click is one click) and the press, which reaches the host through backupNative. The confirm and
 * the outcome sit in the store's `confirm`, so both places show the same. This file imports react and the store only
 * (the top bar's rule): the host is reached through a dynamic import, at the click.
 */
import { useEffect, useReducer, useRef, useState } from 'react';
import { backupArmWhyNotSentence, backupHost, backupVetoSentence, neverArmed, setBackupConfirm, tookOverNow, useBackup, type BackupView, type ReadinessItem } from '@/engine/backupStore';
import type { BackupTakeOverAnswer } from '@/engine/backupProtocol';

// ---------- the two-click confirm ----------

/** as backupProtocol's BACKUP_CONFIRM_MIN_MS / BACKUP_CONFIRM_MAX_MS: the second click 0.6 to 4 s after the first */
export const CONFIRM_MIN_MS = 600;
export const CONFIRM_MAX_MS = 4000;
/** an outcome (TAKING OVER AT …, a refusal) shows this long */
export const OUTCOME_MS = 10000;

type Confirm = BackupView['confirm'];
type ConfirmAction = NonNullable<Confirm['action']>;

/** Is a first click of `action` waiting for its second (within 4 s)? */
export function confirmOpen(c: Confirm, action: ConfirmAction, nowMs: number): boolean {
  return c.action === action && c.firstAt > 0 && nowMs - c.firstAt <= CONFIRM_MAX_MS;
}

/**
 * One click of a two-click button: the second click confirms only 0.6 to 4 s after the first. A click sooner is the
 * double-click's second half and changes nothing; a click later starts over (it is a first click again).
 */
export function confirmClick(c: Confirm, action: ConfirmAction, nowMs: number, reason = ''): { fire: boolean; next: Confirm } {
  if (c.action === action && c.firstAt > 0) {
    const dt = nowMs - c.firstAt;
    if (dt < CONFIRM_MIN_MS) return { fire: false, next: c };
    if (dt <= CONFIRM_MAX_MS) return { fire: true, next: { action: null, firstAt: 0, reason: '' } };
  }
  return { fire: false, next: { action, firstAt: nowMs, reason } };
}

/** The outcome a press left (confirm.action null, its text in `reason`), while it shows. */
export function confirmOutcome(c: Confirm, nowMs: number): string {
  return c.action === null && c.reason && nowMs - c.firstAt < OUTCOME_MS ? c.reason : '';
}

// ---------- the words ----------

export const FG = Object.freeze({ ok: '#6ee7b7', warn: '#ffc94d', bad: '#f36f7c', idle: '#8a90a0' });
const READY_FG: Record<ReadinessItem['tone'], string> = { ok: FG.ok, wait: FG.warn, bad: FG.bad, info: FG.idle };
export const readinessFg = (r: ReadinessItem): string => READY_FG[r.tone];

const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
const clockAt = (ms: number): string => { const d = new Date(ms); return `${hhmm(ms)}:${String(d.getSeconds()).padStart(2, '0')}.${Math.floor(d.getMilliseconds() / 100)}`; };
const sec = (ms: number): string => (Math.max(0, ms) / 1000).toFixed(1);
const roleWord = (r: string): string => (r === 'live' ? 'LIVE' : r === 'standby' ? 'STANDBY' : r === 'ambiguous' ? 'NOT LIVE' : r === 'boot' ? 'FINDING' : r ? r.toUpperCase() : '—');
/** a readiness line as a clause: "Copying 3 songs…" → "copying 3 songs…" (a name or a SHOUTED word keeps its case) */
const clause = (t: string): string => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);

/** Why a STANDBY is not armed, as the role line says it. */
function notArmedReason(v: Pick<BackupView, 'armWhyNot' | 'readiness'>): string {
  if (v.armWhyNot && v.armWhyNot !== 'not-in-sync') return backupArmWhyNotSentence(v.armWhyNot);
  const first = v.readiness.find((r) => r.key !== 'armed' && (r.tone === 'bad' || r.tone === 'wait'));
  return first ? clause(first.text) : backupArmWhyNotSentence(v.armWhyNot);
}

/** Settings › BACKUP › Role, and the popover's first line (§3.1 row 5). */
export function roleLine(v: BackupView): { text: string; fg: string } {
  const st = v.status;
  if (st?.corrupt) return { text: 'backup.json could not be read — set the pair up again (↻ NEW TOKEN, SET TOKEN)', fg: FG.bad };
  if (!v.native) return { text: 'runs in the desktop app', fg: FG.idle };
  if (!v.enabled || v.role === 'off') return { text: 'OFF', fg: FG.idle };
  if (v.role === 'live' && v.peer?.role === 'live') return { text: 'TWO LIVE', fg: FG.bad };
  if (v.watch === 'handover') return { text: 'HANDOVER — the show changes computer at the agreed instant', fg: FG.warn };
  if (v.role === 'live') {
    const t = tookOverNow(v);
    if (t) return { text: `LIVE · TOOK OVER ${hhmm(t.atWallMs)}`, fg: FG.warn };
    return { text: `LIVE · term ${st?.term ?? Math.floor(v.epoch / 2)}`, fg: FG.ok };
  }
  if (v.role === 'boot') return { text: 'HELD · finding the other computer', fg: FG.idle };
  if (v.role === 'ambiguous') return { text: 'NOT LIVE — TAKE OVER?', fg: FG.bad };
  if (v.watch === 'quiet' || v.watch === 'due') {
    return v.armed
      ? { text: `QUIET ${sec(v.quietMs)} s — taking over in ${sec(v.limitMs - v.quietMs)} s`, fg: FG.warn }
      : { text: `QUIET ${sec(v.quietMs)} s — not armed: this computer does not take over by itself`, fg: FG.warn };
  }
  if (v.watch === 'vetoed') return { text: `NOT TAKING OVER — ${backupVetoSentence(v.veto)}`, fg: FG.bad };
  if (v.watch === 'unarmed') return { text: 'NOT TAKING OVER — it is not armed, so it does not take over by itself', fg: FG.bad };
  if (v.armed) return { text: 'STANDBY · ARMED', fg: FG.idle };
  return { text: `STANDBY · NOT ARMED — ${notArmedReason(v)}`, fg: FG.warn };
}

/** Settings › BACKUP › Other computer, and the popover's second line (§3.1 row 6). */
export function otherLine(v: BackupView): { text: string; fg: string } {
  const st = v.status;
  const p = st?.peer ?? null;
  const host = backupHost(v);
  if (!v.native || !v.enabled || !st) return { text: '—', fg: FG.idle };
  if (p && (p.heard || p.paired) && st.compat === 'refused') return { text: `${host} runs another StruKture (schema ${p.sch ?? '?'}) — nothing is copied`, fg: FG.bad };
  if (st.session?.up && p?.paired) {
    const n = p.paths?.length ?? 0;
    const heard = p.heardAgoMs == null ? '' : ` · heard ${(p.heardAgoMs / 1000).toFixed(2)} s ago`;
    return { text: `${host} · ${p.designation} · ${roleWord(p.role)} · StruKture ${p.version} build ${p.build}${heard} · page ${Math.round(p.pageHz)} Hz · ${n} path${n === 1 ? '' : 's'}`, fg: (p.heardAgoMs ?? 0) > 1000 ? FG.warn : FG.ok };
  }
  if (v.refusal === 'auth') return { text: `found ${host} — its token differs: SET TOKEN here`, fg: FG.warn };
  if (v.refusal === 'designation') return { text: `found ${host} — both computers are set to ${st.designation}: set one of them to ${st.designation === 'MAIN' ? 'BACKUP' : 'MAIN'}`, fg: FG.warn };
  if (v.refusal === 'busy') return { text: `found ${host} — it already has a backup: only one pair works`, fg: FG.warn };
  if (p?.heard) return { text: `found ${host} — pairing…`, fg: FG.warn };
  return { text: 'not found — is BACKUP on there, on the same network?', fg: FG.idle };
}

// ---------- TAKE OVER / RECLAIM (§3.4) ----------

export interface TakeOverPlan {
  /** on a STANDBY the button; on the LIVE computer a note instead */
  show: 'action' | 'live-note';
  word: 'TAKE OVER' | 'RECLAIM';
  /** set: the button is disabled, and this is why (its hover and the grey line under it) */
  disabled: string;
  /** the host's answer is on its way (TAKING OVER …): clicks wait */
  busy: boolean;
  /** TAKE OVER ANYWAY (the operator's force): no handover, no DMX overlap */
  force: boolean;
  /** what the ANYWAY form names, or the nobody-LIVE line */
  problem: string;
  /** the problem's code, for the host's `forced` LOG line ('' for none) */
  problemCode: string;
  /** what the button says now */
  label: string;
  /** its hover */
  help: string;
  /** a grey line under it ('' for none) */
  line: string;
}

/** A refusal the host gave the last press (shown 10 s; a precondition offers the ANYWAY form meanwhile). */
interface Refusal { code: string; text: string; at: number; anyway: boolean }
let lastRefusal: Refusal | null = null;

/** the host's codes for a press that must simply wait (no ANYWAY) */
const WAIT_CODES = new Set(['switching', 'handover', 'busy', 'page', 'boot']);
/** the press reached nothing that could answer, or there is nothing to take over: no ANYWAY either */
const DEAD_CODES = new Set(['not-built', 'call', 'no-answer', 'live', 'off']);

function refusalSentence(code: string, reason: string, host: string): string {
  switch (code) {
    case 'no-session': return `${host} cannot be reached — it stands by when it hears this one`;
    case 'not-in-sync': return 'this computer is not in step with the LIVE one';
    case 'show': return 'the two computers hold different shows';
    case 'versions': return 'the two computers run different StruKture versions';
    case 'transport': return "this computer's transport is not in step";
    case 'switching': return `${host} is switching songs — wait a moment.`;
    case 'handover': case 'busy': return 'A handover is already under way.';
    case 'page': return "This computer's page is not running — it cannot take over.";
    case 'live': return 'this computer is LIVE already';
    case 'off': return 'BACKUP is off on this computer';
    default: return reason || code;
  }
}

/** The button a STANDBY shows (the popover and Settings › BACKUP alike). `ownVersion` names this computer's StruKture. */
export function takeOverPlan(v: BackupView, nowMs = Date.now(), ownVersion = '', refusal: Refusal | null = lastRefusal): TakeOverPlan {
  const word = v.designation === 'MAIN' ? 'RECLAIM' : 'TAKE OVER';
  const host = backupHost(v);
  const st = v.status;
  const p = st?.peer ?? null;
  const ref = refusal && nowMs - refusal.at < OUTCOME_MS ? refusal : null;
  const base: TakeOverPlan = { show: 'action', word, disabled: '', busy: false, force: false, problem: '', problemCode: '', label: word, line: '',
    help: `Make this computer LIVE now; ${host} stands by at the same instant, 0.3 s after the second click — no output goes out twice and none is missed. Click twice — the second click 0.6 to 4 s after the first.` };
  if (v.native && v.enabled && v.role === 'live') return { ...base, show: 'live-note', label: 'LIVE — TAKE OVER on the other computer hands the show over', help: '' };
  const off = (why: string): TakeOverPlan => ({ ...base, disabled: why, line: why });
  if (!v.native || !v.enabled || v.role === 'off') return off('BACKUP is off on this computer.');
  if (v.watch === 'handover') return off('A handover is already under way.');
  if (v.role === 'boot') return off('BACKUP is still finding the other computer — a few seconds.');
  if (v.armWhyNot === 'page') return off("This computer's page is not running — it cannot take over.");
  if (!st?.session?.up && v.refusal) return off('Not paired with the other computer — Settings › BACKUP › Other computer says why.');
  if (ref && WAIT_CODES.has(ref.code)) return off(ref.text);

  // the form: nobody LIVE, the ANYWAY form naming the first problem, or the plain handover
  const nobodyLive = v.role === 'ambiguous' || (!!p?.heard && p.role !== 'live');
  let problem = '';
  let problemCode = '';
  const found = (code: string, text: string) => { problemCode = code; problem = text; };
  if (!nobodyLive) {
    const own = v.ownReadiness;
    const lag = (st?.mirror?.rev ?? 0) - (st?.mirror?.appliedRev ?? 0);
    const copying = own ? Math.max(own.songs - own.songsReady, own.files.left > 0 ? 1 : 0) : 0;
    const err = v.follower.errMs;
    if (!st?.session?.up || !p?.heard) found('no-session', `${host} cannot be reached — it stands by when it hears this one`);
    else if (st.compat === 'refused') found('versions', `the two computers run different StruKture versions (${ownVersion ? `${ownVersion} · ` : ''}${p.version})`);
    else if (lag > 0) found('behind', `the show here is ${lag} change${lag === 1 ? '' : 's'} behind`);
    else if (copying > 0) found('copying', `${copying} song${copying === 1 ? ' is' : 's are'} still copying`);
    else if (err != null && Math.abs(err) > 20) found('transport', `this computer's transport is ${Math.round(Math.abs(err))} ms off`);
    else if (neverArmed(st)) found('never-armed', 'never armed since StruKture started here');
    else if (!st.armed) found(st.armWhyNot, `not armed: ${backupArmWhyNotSentence(st.armWhyNot)}`);
    else if (ref?.anyway) found(ref.code, ref.text);
  }
  const force = nobodyLive || !!problem;
  const action: ConfirmAction = force ? 'anyway' : 'takeover';
  const plan: TakeOverPlan = { ...base, force, problem: nobodyLive ? 'nobody is LIVE — this computer goes LIVE' : problem, problemCode: nobodyLive ? 'nobody-live' : problemCode,
    label: problem ? `${word} ANYWAY` : word, line: problem,
    help: nobodyLive ? `Nobody is LIVE: this computer goes LIVE at once and sends the show. Click twice — the second click 0.6 to 4 s after the first.`
      : problem ? `Make this computer LIVE at once although ${problem}: ${host} stands down as soon as it hears this one — with one DMX zero frame, no 11 s overlap. Click twice — the second click 0.6 to 4 s after the first.`
      : base.help };
  const outcome = confirmOutcome(v.confirm, nowMs);
  if (outcome) return { ...plan, label: outcome, busy: /…$/.test(outcome) };
  if (confirmOpen(v.confirm, action, nowMs)) {
    const label = nobodyLive ? `${word} — CLICK AGAIN: nobody is LIVE — this computer goes LIVE`
      : problem ? `${word} ANYWAY — CLICK AGAIN: ${problem}`
      : `${word} — CLICK AGAIN TO CONFIRM${v.local.playing || p?.playing ? ' — between songs is cleanest' : ''}`;
    return { ...plan, label };
  }
  return plan;
}

const ing = (word: TakeOverPlan['word']) => (word === 'RECLAIM' ? 'RECLAIMING' : 'TAKING OVER');

/** The host's answer to a press, as the button says it for 10 s. */
export function takeOverOutcome(word: TakeOverPlan['word'], r: BackupTakeOverAnswer, host: string, atWallMs: number): { text: string; refusal: Refusal | null } {
  if (r.ok) return { text: `${ing(word)} AT ${clockAt(atWallMs)}…`, refusal: null };
  const code = String(r.code || '');
  if (code === 'no-ack' || code === 'timeout') return { text: `${word} did not reach ${host} — nothing changed`, refusal: null };
  if (code === 'refused' || code === 'peer-refused' || code === 'clock') return { text: `${word} refused by ${host}: ${r.reason || code} — nothing changed`, refusal: null };
  const sentence = refusalSentence(code, r.reason, host);
  if (DEAD_CODES.has(code)) return { text: `${word} not taken: ${sentence}`, refusal: null };
  const now = Date.now();
  if (WAIT_CODES.has(code)) return { text: sentence, refusal: { code, text: sentence, at: now, anyway: false } };
  return { text: `${word} not taken: ${sentence} — nothing changed`, refusal: { code, text: sentence, at: now, anyway: true } };
}

/** A native event the button answers: a handover that failed after the press was taken, or one that is done. */
export function noteTakeOverEvent(ev: { code?: unknown; [k: string]: unknown }): void {
  const v = useBackup.getState();
  const word: TakeOverPlan['word'] = v.designation === 'MAIN' ? 'RECLAIM' : 'TAKE OVER';
  const host = backupHost(v);
  if (ev.code === 'handover-done') { if (v.confirm.action === null && v.confirm.reason) setBackupConfirm({ action: null, firstAt: 0, reason: '' }); return; }
  if (ev.code !== 'handover-failed') return;
  const sub = [ev.why, ev.failure, ev.result, ev.cause].map((x) => String(x ?? '')).join(' ');
  const text = /no-ack|timeout/.test(sub) ? `${word} did not reach ${host} — nothing changed` : `${word} refused by ${host}${ev.reason ? `: ${String(ev.reason)}` : ''} — nothing changed`;
  setBackupConfirm({ action: null, firstAt: Date.now(), reason: text });
}

/** The press itself (the second click): the host schedules the handover, or goes LIVE at once for the ANYWAY form. */
async function fireTakeOver(plan: TakeOverPlan): Promise<void> {
  const host = backupHost(useBackup.getState());
  setBackupConfirm({ action: null, firstAt: Date.now(), reason: `${ing(plan.word)}…` });
  let r: BackupTakeOverAnswer;
  let atWall = Date.now() + (plan.force ? 0 : 300);
  try {
    const m = await import('@/engine/backupNative');
    r = await m.backupTakeOver(plan.force, plan.force ? plan.problemCode : '');
    const at = r.ok && r.atMono != null ? m.perfAt(r.atMono) : null;
    if (at != null) atWall = Date.now() + (at - performance.now());
  } catch (e) {
    r = { ok: false, code: 'call', reason: e instanceof Error ? e.message : String(e) };
  }
  const out = takeOverOutcome(plan.word, r, host, atWall);
  lastRefusal = out.refusal;
  setBackupConfirm({ action: null, firstAt: Date.now(), reason: out.text });
}

/** One click on TAKE OVER / RECLAIM (Settings › BACKUP or the chip's popover). The model can never press it. */
export function clickTakeOver(ownVersion = '', nowMs = Date.now()): void {
  const v = useBackup.getState();
  const plan = takeOverPlan(v, nowMs, ownVersion);
  if (plan.show !== 'action' || plan.disabled || plan.busy) return;
  const { fire, next } = confirmClick(v.confirm, plan.force ? 'anyway' : 'takeover', nowMs, plan.problem);
  setBackupConfirm(next);
  if (fire) void fireTakeOver(plan);
}

/** Tests: forget the last refusal. */
export function resetTakeOverForTest(): void { lastRefusal = null; }

// ---------- the chip ----------

/** what the live region says: the chip's words without the countdown (it would speak ten times a second) */
const spoken = (text: string): string => text.replace(/\s\d+(\.\d+)?\s?s$/, '');

function openBackupSettings(): void {
  void import('@/store/app').then((m) => { const app = m.useApp.getState(); app.setSettingsTab('backup'); app.openSettings(true); });
}

/** The TAKE OVER / RECLAIM button of the popover (Settings › BACKUP renders the same plan as its row 7). */
function TakeOverButton({ v, ownVersion }: { v: BackupView; ownVersion: string }) {
  const plan = takeOverPlan(v, Date.now(), ownVersion);
  if (plan.show === 'live-note') return <div className="bkpop-note">{plan.label}</div>;
  return (
    <>
      <button type="button" className={`bkpop-btn${plan.force ? ' anyway' : ''}`} aria-disabled={plan.disabled || plan.busy ? true : undefined}
        data-help-title={plan.word} data-help={plan.help} data-help-disabled={plan.disabled || undefined}
        onClick={() => clickTakeOver(ownVersion)}>{plan.label}</button>
      {plan.line && <div className="bkpop-line">{plan.line}</div>}
    </>
  );
}

function BackupPopover({ ownVersion }: { ownVersion: string }) {
  const v = useBackup((s) => s);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  // the confirm window and an outcome run out with no store change: a look every 250 ms while the popover shows
  useEffect(() => { const t = setInterval(tick, 250); return () => clearInterval(t); }, []);
  const role = roleLine(v);
  const other = otherLine(v);
  return (
    <div className="bkpop" role="dialog" aria-label="BACKUP">
      <div className="bkpop-hd">BACKUP</div>
      <div className="bkpop-row"><span className="bkpop-lbl">THIS COMPUTER</span><span style={{ color: role.fg }}>{v.designation} · {role.text}</span></div>
      <div className="bkpop-row"><span className="bkpop-lbl">OTHER COMPUTER</span><span style={{ color: other.fg }}>{other.text}</span></div>
      {v.readiness.slice(0, 5).map((r) => (
        <div key={r.key} className="bkpop-ready" data-help-title={r.key.toUpperCase()} data-help={r.help}><span className="bkpop-dot" style={{ background: readinessFg(r) }} />{r.text}</div>
      ))}
      {v.enabled && <TakeOverButton v={v} ownVersion={ownVersion} />}
      <button type="button" className="bkpop-link" data-help-title="Settings › BACKUP" data-help="Open Settings at BACKUP: the pairing, the network, STANDBY AUDIO and the whole readiness list." onClick={openBackupSettings}>→ Settings › BACKUP</button>
    </div>
  );
}

export function BackupChip({ version = '' }: { version?: string } = {}) {
  const chip = useBackup((s) => s.chip);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!chip.visible) setOpen(false); }, [chip.visible]);
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => { if (!wrap.current?.contains(e.target as Node)) setOpen(false); };
    // Escape closes the popover and nothing else (the keyboard's Escape never sees it)
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); } };
    document.addEventListener('pointerdown', down, true);
    document.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('pointerdown', down, true); document.removeEventListener('keydown', key, true); };
  }, [open]);
  if (!chip.visible) return null;
  const pulse = chip.dot === 'warn' && /^QUIET/.test(chip.text);
  return (
    <div className="bkwrap" ref={wrap}>
      <button type="button" className={`bkchip ${chip.tone}`} data-help-title="BACKUP" data-help={chip.help} aria-label={chip.aria}
        aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}>
        {chip.dot && <span className={`dot ${chip.dot}${pulse ? ' pulse' : ''}`} />}
        {chip.text}
      </button>
      <span className="bkchip-live" aria-live="polite">{spoken(chip.text)}</span>
      {open && <BackupPopover ownVersion={version} />}
    </div>
  );
}
