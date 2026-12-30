/**
 * BACKUP STRUKTURE [0.43.0] — what a STANDBY lets the operator touch (§2.11, D13, Q10): the LIVE computer is the show's
 * authority, so every panel that edits the show is read-only here; the panels that only look (LOG, USER GUIDE, SHOW
 * CHECK, the deck views, NDI, REALTIME, LIVE ANALYSIS) pass everything. Settings tabs that belong to this computer stay
 * editable; the project's are disabled but for the THIS COMPUTER rows. And the sentences a STANDBY says where it refuses
 * (§3.5). Pure: the shell's guard, the keyboard, the menus and Settings read it.
 *
 * A STANDBY here is any role but LIVE while BACKUP is on — booting (HELD · FINDING), ambiguous or STANDBY — as
 * backupGate.isStandbyNow has it: the transport follows the LIVE computer and the show is edited there.
 */
import type { PanelKey } from '@/dock/tree';

export type PanelPolicy = 'view' | 'readonly';

const VIEW: ReadonlySet<PanelKey> = new Set<PanelKey>(['log', 'guide', 'showcheck', 'deckviewer', 'deckhistory', 'ndi', 'realtime', 'live', 'cuecaller']);

export const PANEL_POLICY: Readonly<Record<PanelKey, PanelPolicy>> = Object.freeze({
  timeline: 'readonly', waveform: 'readonly', notes: 'readonly', curves: 'readonly', keyframes: 'readonly', stems: 'readonly', analysis: 'readonly',
  midi: 'readonly', routing: 'readonly', realtime: 'view', live: 'view', timecode: 'readonly', perform: 'readonly', cuesheet: 'readonly', log: 'view',
  generator: 'readonly', moods: 'readonly', lyrics: 'readonly', settracker: 'readonly', resolume: 'readonly', resolumeBrowser: 'readonly',
  resolumeTimeline: 'readonly', ndi: 'view', lightact: 'readonly', library: 'readonly', decksync: 'readonly', deckviewer: 'view',
  deckhistory: 'view', guide: 'view', notch: 'readonly', unreal: 'readonly', blender: 'readonly', essentia: 'readonly', showcheck: 'view', cuecaller: 'view', cuelanes: 'readonly', disguise: 'readonly', touchdesigner: 'readonly', shotz: 'readonly', stagedesign: 'readonly',
} satisfies Record<PanelKey, PanelPolicy>);

export function panelPolicy(key: PanelKey): PanelPolicy {
  return PANEL_POLICY[key] ?? (VIEW.has(key) ? 'view' : 'readonly');
}

/** Settings tabs whose controls are disabled on a STANDBY (but for the rows marked `machine`) */
export const STANDBY_LOCKED_TABS: readonly string[] = Object.freeze(['audio', 'osc', 'transport', 'tc', 'midi', 'models']);
/** Settings tabs that belong to this computer and stay editable on a STANDBY */
export const STANDBY_OPEN_TABS: readonly string[] = Object.freeze(['look', 'mcp', 'unreal', 'blender', 'shotz', 'backup', 'remote', 'plugins']);

/** BACKUP on and this computer not LIVE (booting, ambiguous or STANDBY), from the store's view of the host's word. */
export function isStandbyView(v: { enabled: boolean; role: string; native?: boolean }): boolean {
  return v.native !== false && !!v.enabled && v.role !== 'live' && v.role !== 'off';
}

/**
 * A key a STANDBY still takes (useKeyboard, and the guard of a read-only panel): help (F1), Escape, Tab, Settings
 * (Ctrl/Cmd+,), and the keys that only move the view — PgUp / PgDn (a section jump moves the view; a seek it would make
 * is the transport's to refuse), Z (frame the selection) and the UI scale (Ctrl/Cmd + = − 0) — and Save (Ctrl/Cmd+S,
 * Shift for Save As), which the File menu does not refuse either.
 */
export function standbyAllowsKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): boolean {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'F1' || e.key === 'Escape' || e.key === 'Tab') return true;
  if (mod && !e.altKey && (e.key === ',' || e.key === '=' || e.key === '+' || e.key === '-' || e.key === '_' || e.key === '0' || e.key === 's' || e.key === 'S')) return true;
  if (e.key === 'PageUp' || e.key === 'PageDown') return true;
  return !mod && !e.altKey && !e.shiftKey && (e.key === 'z' || e.key === 'Z');
}

/** The keys that play, stop and loop (useKeyboard): refused on a STANDBY in the transport's words. */
export function standbyTransportKey(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey'>): string {
  if (e.ctrlKey || e.metaKey || e.altKey) return '';
  switch (e.key) {
    case ' ': return 'PLAY';
    case 'i': case 'I': return 'LOOP IN';
    case 'o': case 'O': return 'LOOP OUT';
    case 'l': case 'L': return 'LOOP';
    default: return '';
  }
}

// ---------- the words (§2.11, §3.5) ----------

/** The LOG line of a press a read-only panel stopped (logRepeat, source backup). */
export const STANDBY_EDIT_LINE = 'STANDBY — the LIVE computer edits the show; this view follows it';
/** The LOG line of a menu command or a start-screen button a STANDBY refuses (File › New / Open / Open Recent / Import package). */
export const STANDBY_MENU_LINE = 'STANDBY — this computer holds the show the LIVE computer runs: switch BACKUP off first to open another';
/** The hover of a control that runs only on the LIVE computer. */
export const STANDBY_RUNS_THERE = 'STANDBY — this runs on the LIVE computer.';

/** The one-line strip at the top of a read-only panel, by role (`host` is the LIVE computer's name or "the LIVE computer"). */
export function standbyStrip(role: string, host: string): string {
  if (role === 'boot') return 'HELD · FINDING — BACKUP finds the other computer first (a few seconds); edits wait until this computer is LIVE';
  // only a MAIN boots AMBIGUOUS: its button is RECLAIM (D8)
  if (role === 'ambiguous') return 'NOT LIVE — nobody here is sure who is LIVE; RECLAIM (Settings › BACKUP) makes this computer LIVE';
  return `STANDBY — ${host} is LIVE: edit the show there; this view follows it`;
}

/** The strip's hover (§3.5). */
export function standbyStripHelp(host: string): string {
  return `STANDBY — ${host} is LIVE: edit the show there; every change is copied here within a second. Scrolling, zooming and the view controls still work here.`;
}

/** The hover of a Settings row the LIVE computer owns. */
export function standbySettingsHelp(host: string): string {
  return `STANDBY — ${host} is LIVE: change this there; it is copied here by itself`;
}

/** ▶ ■ ⏮, TEMPO, loop and scrub. */
export function standbyTransportHelp(host: string): string {
  return `STANDBY — ${host} drives the transport; this computer follows it silently. TAKE OVER (Settings › BACKUP) makes this computer LIVE.`;
}

export function standbyBlackoutHelp(host: string): string {
  return `STANDBY — press BLACKOUT on ${host}, the LIVE computer. This one follows its BLACKOUT and sends nothing.`;
}

export function standbyPanicHelp(host: string): string {
  return `STANDBY — press PANIC on ${host}. Here it would only stop this computer's silent copy.`;
}

/** A SET LIST song row. */
export function standbySongHelp(host: string): string {
  return `STANDBY — ${host} picks the song.`;
}

/**
 * SHOW CHECK on a STANDBY (X20): a fix that only brings a view forward acts, and CONNECT to Arena (it connects this
 * computer read-only, so a takeover can adopt Arena's clips); every other fix changes the show or this computer's
 * outputs, so it waits for the LIVE computer.
 */
export function standbyFixAllowed(fix: { act?: string } | null | undefined): boolean {
  return !fix || !fix.act || fix.act === 'arena-connect';
}
