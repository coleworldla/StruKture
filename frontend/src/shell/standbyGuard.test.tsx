/**
 * BACKUP STRUKTURE [0.43.0] — the STANDBY read-only guard (§2.11): in KEYFRAMES on a STANDBY a press, a double-click, a
 * drag, a key, a React onClick, an input and a change edit nothing (one LOG line a press), while the wheel zooms, a
 * middle-button press pans and `[data-standby-ok]` passes; LIVE again, the same canvas edits (no remount). The panels
 * that only look pass everything. SHOW CHECK runs only the fixes that show a view, and CONNECT (X20). Settings locks the
 * project's rows with the STANDBY hover and keeps THIS COMPUTER's; the keyboard refuses Delete and Ctrl+Z but takes F1
 * and Escape; File › Open from the menu is refused with its LOG line.
 */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { KeyframesPanel } from '@/panels/Keyframes';
import { ShowCheckPanel } from '@/panels/ShowCheck';
import { useKeyboard } from '@/shell/useKeyboard';
import { StandbyGuard } from '@/shell/StandbyGuard';
import { closeShortcuts, useShortcutsDialog } from '@/shell/KeyboardShortcutsDialog';
import { SettingsOverlay } from '@/settings/SettingsOverlay';
import { defaultSettings, useSettings } from '@/settings/settings';
import { setKfPrefs, usePrefs } from '@/persist/prefs';
import { useApp } from '@/store/app';
import { E, setActiveSong, setNotes, songDataFor, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { kfB2x, kfGeom, kfUi, type KfPlacedRow } from '@/engine/drawKf';
import { refreshKeyframes } from '@/engine/keyframes';
import { clearHistory, pushUndo, undoDepth } from '@/engine/notes';
import { pause, seekTo, useTransport } from '@/engine/clock';
import { useProject } from '@/engine/projectStore';
import { applyBackupStatus, resetBackupStoreForTest } from '@/engine/backupStore';
import { resetBackupGateForTest, setPageHolds } from '@/engine/backupGate';
import { PANEL_POLICY, panelPolicy, STANDBY_EDIT_LINE, STANDBY_MENU_LINE, STANDBY_RUNS_THERE, standbyAllowsKey } from '@/engine/standbyPolicy';
import { chipOf, itemKey, publishShowReport, verdictOf, type ShowFix, type ShowItem, type ShowReport } from '@/engine/showCheckStore';
import { installNativeCommands, standbyRefusesCommand } from '@/bridge/commands';
import { fakePeer, fakeStatus } from '@/test/backupTestKit';
import { resolveHoverHelp } from '@/shell/hoverHelpContent';
import { clearLog, logEntries } from '@/log/log';
import type { BackupRole } from '@/engine/backupProtocol';

const calls = vi.hoisted(() => ({ show: [] as unknown[], fix: [] as string[], opened: 0 }));
vi.mock('@/engine/mcpView', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/engine/mcpView')>()), showInApp: async (t: unknown) => { calls.show.push(t); return { opened: [], focused: [], notes: [] }; } }));
vi.mock('@/engine/showCheckActions', () => ({ runShowFix: async (f: ShowFix) => { calls.fix.push(f.act ?? ''); return true; } }));
vi.mock('@/engine/showCheck', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/engine/showCheck')>()), runShowCheck: async () => null }));
vi.mock('@/engine/project', async (importOriginal) => ({ ...(await importOriginal<typeof import('@/engine/project')>()), openProject: async () => { calls.opened++; } }));

const rect = { left: 0, top: 0, width: 400, height: 216, right: 400, bottom: 216, x: 0, y: 0, toJSON: () => ({}) };
let root: Root | undefined;
let host: HTMLDivElement | undefined;
let canvas: HTMLCanvasElement;
const probe = { click: 0, input: 0, change: 0, ok: 0 };

function analysis(): Analysis {
  const f = new Float32Array(900).fill(0.5);
  return { dur: 30, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 60, beats: [0], downbeats: [0],
    C: { full: f, low: f, bass: f, mid: f, high: f, pitch: f, energy: f, brightness: f, vocal: f, density: f },
    flux: f, wpk: f, pitchData: f, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 30, name: 'Verse', color: '#abcdef', e: 0.5 }] } as Analysis;
}

/** what a panel body holds besides the canvas: a button, a field and a select with React handlers, and a view control */
function Probe() {
  const [v, setV] = useState('');
  return (
    <div>
      <button type="button" className="probe-btn" onClick={() => { probe.click++; }}>EDIT</button>
      <input className="probe-in" value={v} onInput={() => { probe.input++; }} onChange={(e) => { probe.change++; setV(e.target.value); }} />
      <select className="probe-sel" defaultValue="a" onChange={() => { probe.change++; }}><option value="a">a</option><option value="b">b</option></select>
      <button type="button" className="probe-ok" data-standby-ok="" onClick={() => { probe.ok++; }}>ZOOM</button>
    </div>
  );
}

function Harness() {
  useKeyboard();
  return <StandbyGuard panelKey="keyframes"><div data-panel-key="keyframes"><KeyframesPanel /><Probe /></div></StandbyGuard>;
}

function fire(el: Element, type: string, x: number, y: number, init: MouseEventInit = {}) {
  const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: Math.round(x), clientY: Math.round(y), button: 0, ...init });
  act(() => { el.dispatchEvent(ev); });
  return ev;
}
function keyOn(el: EventTarget, key: string, init: KeyboardEventInit = {}) {
  const ev = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => { el.dispatchEvent(ev); });
  return ev;
}
const press = (key: string, init: KeyboardEventInit = {}) => keyOn(document.body, key, init);
const lane = (id: string) => E.kfTracks.find((t) => t.id === id)!;
function laneRow(id: string): KfPlacedRow { return kfGeom(canvas)!.rows.find((r) => r.kind === 'track' && r.track.id === id)!; }
const X = (b: number) => kfB2x(b, kfGeom(canvas)!);
const Y = (id: string, v: number) => { const row = laneRow(id); return row.top + 6 + (1 - v) * (row.h - 12); };
const t = (id: string, keys: KfTrack['keys'] = []): KfTrack => ({ id, name: id.toUpperCase(), addr: '', color: '#ff4d8f', smooth: false, keys });
const lines = () => logEntries().map((e) => `${e.level}: ${e.msg}`);
const strip = () => host!.querySelector('.sbstrip')?.textContent ?? null;

/** the host says this computer is `role` (BACKUP on; 'off' switches it off): the gate (keys, menus) and the store (the UI) */
function become(role: BackupRole) {
  act(() => {
    setPageHolds({}, role, 3);
    applyBackupStatus(fakeStatus({ enabled: role !== 'off', role, designation: 'BACKUP', epoch: 3, term: 1,
      peer: fakePeer({ designation: 'MAIN', host: 'MAIN-PC', role: role === 'live' ? 'standby' : 'live' }),
      session: { up: true, sinceMs: 1, rttMs: 1, offsetMs: 0 } }));
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(rect as DOMRect);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  resetBackupGateForTest();
  resetBackupStoreForTest();
  clearLog();
  clearHistory();
  Object.assign(probe, { click: 0, input: 0, change: 0, ok: 0 });
  calls.show = []; calls.fix = []; calls.opened = 0;
  songDataFor('sb-guard').analysis = analysis();
  setActiveSong('sb-guard');
  E.paramGroups = [];
  E.lanes = [{ name: 'Low', color: '#f00' }];
  setNotes([]);
  E.kfZoom = 1; E.kfOff = 0; E.kfScrollY = 0; E.kfSolo = null;
  kfUi.multi = new Set(); kfUi.keySel = null; kfUi.drag = null; kfUi.marquee = null;
  useApp.setState({ ready: true, kfSnap: true, kfSel: null, kfMenu: null, snSel: null, edMenu: null, kfDraw: false, settingsOpen: false, drawer: false });
  usePrefs.setState((s) => ({ editorVisibility: { ...s.editorVisibility, keyframes: { ...s.editorVisibility.keyframes, tempo: false } }, rev: s.rev + 1 }));
  setKfPrefs({ kfFollow: false, kfLayers: { waveform: false, hits: false, cues: false } });
  useTransport.setState({ playing: false, dur: 30, loopA: null, loopB: null, loopOn: false });
  seekTo(0);
  closeShortcuts();
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
});
afterEach(() => {
  pause();
  if (root) act(() => { root!.unmount(); });
  root = undefined; host?.remove(); host = undefined;
  resetBackupGateForTest();
  resetBackupStoreForTest();
  useApp.getState().openSettings(false);
  useSettings.getState().replace(defaultSettings());
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

function mountKeyframes() {
  E.kfTracks = [t('a', [[6, 0.5]]), t('b')];
  songDataFor('sb-guard').kfTracks = E.kfTracks;
  act(() => { root!.render(<Harness />); });
  act(() => { useApp.getState().setKfSel('a'); refreshKeyframes(); });
  canvas = host!.querySelector('canvas')!;
}

describe('KEYFRAMES on a STANDBY', () => {
  it('the strip names the LIVE computer; a press, a drag, a double-click and keys edit nothing — one LOG line a press', () => {
    mountKeyframes();
    become('standby');
    expect(strip()).toBe('STANDBY — MAIN-PC is LIVE: edit the show there; this view follows it');
    expect(host!.querySelector('.sbstrip')!.getAttribute('data-help')).toContain('every change is copied here within a second');
    const before = JSON.stringify(E.kfTracks.map((x) => x.keys));
    const depth = undoDepth();
    expect(fire(canvas, 'pointerdown', X(6), Y('a', 0.5)).defaultPrevented).toBe(true);   // the key under it is not picked up
    fire(canvas, 'pointermove', X(12), Y('a', 0.9), { buttons: 1 });
    fire(canvas, 'pointerup', X(12), Y('a', 0.9));
    fire(canvas, 'dblclick', X(8), Y('b', 0.5));                                          // a key here on a LIVE computer
    expect(keyOn(canvas, 'Delete').defaultPrevented).toBe(true);
    keyOn(canvas, 'f');
    expect(JSON.stringify(E.kfTracks.map((x) => x.keys))).toBe(before);
    expect(undoDepth()).toBe(depth);
    const said = lines().filter((l) => l.startsWith(`info: ${STANDBY_EDIT_LINE}`));
    expect(said).toHaveLength(1);                                                         // folded ×N, never a line an event
    expect(said[0]).toMatch(/×\d+$/);
  });

  it('a React onClick, an input and a change inside the body do nothing; [data-standby-ok] passes', () => {
    mountKeyframes();
    become('standby');
    act(() => { host!.querySelector<HTMLButtonElement>('.probe-btn')!.click(); });
    const field = host!.querySelector<HTMLInputElement>('.probe-in')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'x');
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const sel = host!.querySelector<HTMLSelectElement>('.probe-sel')!;
    act(() => { sel.value = 'b'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(probe).toMatchObject({ click: 0, input: 0, change: 0 });
    act(() => { host!.querySelector<HTMLButtonElement>('.probe-ok')!.click(); });
    expect(probe.ok).toBe(1);
    // LIVE: the same controls work
    become('live');
    act(() => { host!.querySelector<HTMLButtonElement>('.probe-btn')!.click(); });
    expect(probe.click).toBe(1);
  });

  it('the wheel zooms and a middle-button drag pans: the view is not the show', () => {
    mountKeyframes();
    become('standby');
    const zoom = E.kfZoom;
    act(() => { canvas.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: 200, clientY: 100 })); });
    expect(E.kfZoom).toBeGreaterThan(zoom);
    act(() => { E.kfZoom = 4; E.kfOff = 20; refreshKeyframes(); });
    fire(canvas, 'pointerdown', 200, 100, { button: 1, buttons: 4 });
    fire(canvas, 'pointermove', 160, 100, { buttons: 4 });
    expect(E.kfOff).toBeGreaterThan(20);
    fire(canvas, 'pointerup', 160, 100, { button: 1 });
    expect(lines().filter((l) => l.includes(STANDBY_EDIT_LINE))).toEqual([]);
  });

  it('LIVE again: no strip, the same canvas (no remount) and a double-click adds its key', () => {
    mountKeyframes();
    become('standby');
    const box = host!.querySelector('[data-standby]');
    expect(box?.getAttribute('data-standby')).toBe('readonly');
    become('live');
    expect(strip()).toBeNull();
    expect(host!.querySelector('canvas')).toBe(canvas);
    expect(host!.querySelector<HTMLElement>('[data-panel-key="keyframes"]')!.parentElement!.style.display).toBe('contents');
    fire(canvas, 'dblclick', X(8), Y('b', 0.5));
    expect(lane('b').keys.map((k) => k[0])).toEqual([8]);
  });

  it('booting and NOT LIVE say so in the strip', () => {
    mountKeyframes();
    become('boot');
    expect(strip()).toMatch(/^HELD · FINDING/);
    become('ambiguous');
    expect(strip()).toMatch(/^NOT LIVE — nobody here is sure who is LIVE/);
  });
});

describe('the keyboard and the menus on a STANDBY', () => {
  it('useKeyboard refuses Delete, Ctrl+Z and Space with their lines; F1 and Escape work', () => {
    mountKeyframes();
    act(() => { pushUndo({ label: 'an edit before' }); lane('a').keys.push([10, 0.2]); });
    const depth = undoDepth();
    act(() => { kfUi.multi = new Set([lane('a').keys[0]]); });
    become('standby');
    press('Delete');
    press('z', { ctrlKey: true });
    expect(lane('a').keys).toHaveLength(2);
    expect(undoDepth()).toBe(depth);
    press(' ');
    expect(useTransport.getState().playing).toBe(false);
    expect(lines()).toContain('info: STANDBY — the LIVE computer drives the transport (PLAY not taken)');
    expect(lines().some((l) => l.startsWith(`info: ${STANDBY_EDIT_LINE}`))).toBe(true);
    expect(press('o', { ctrlKey: true }).defaultPrevented).toBe(true);                    // Ctrl+O: another show
    expect(calls.opened).toBe(0);
    expect(lines()).toContain(`info: ${STANDBY_MENU_LINE}`);
    press('F1');
    expect(useShortcutsDialog.getState().open).toBe(true);
    act(() => { closeShortcuts(); kfUi.multi = new Set(); useApp.setState({ drawer: true }); });
    press('Escape');
    expect(useApp.getState().drawer).toBe(false);
    expect(standbyAllowsKey({ key: 'Delete', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(false);
    expect(standbyAllowsKey({ key: 'z', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe(false);
    expect(standbyAllowsKey({ key: 'PageDown', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })).toBe(true);
  });

  it('File › Open, New, Open Recent, Import package and the transport from the menu are refused; Save and the view are not', () => {
    expect(standbyRefusesCommand('file.open')).toBe(false);                               // BACKUP off: nothing refused
    become('standby');
    const listeners: ((p: unknown) => void)[] = [];
    window.__JUCE__ = { backend: { emitEvent: () => undefined, addEventListener: (name: string, fn: (p: unknown) => void) => { if (name === 'strukture_native_command') listeners.push(fn); return 1; } } } as never;
    const stop = installNativeCommands();
    act(() => { for (const fn of listeners) fn({ command: 'file.open' }); });
    expect(calls.opened).toBe(0);
    expect(lines()).toContain(`info: ${STANDBY_MENU_LINE}`);
    for (const c of ['file.new', 'file.open_recent', 'file.import_package']) expect([c, standbyRefusesCommand(c)]).toEqual([c, true]);
    expect(standbyRefusesCommand('transport.play_pause')).toBe(true);
    expect(lines()).toContain('info: STANDBY — the LIVE computer drives the transport (PLAY not taken)');
    for (const c of ['file.save', 'view.setlist', 'help.guide', 'app.about']) expect([c, standbyRefusesCommand(c)]).toEqual([c, false]);
    become('live');
    act(() => { for (const fn of listeners) fn({ command: 'file.open' }); });
    expect(calls.opened).toBe(1);
    stop();
    delete window.__JUCE__;
  });
});

describe('the panels that only look', () => {
  it('pass everything on a STANDBY, with no strip', () => {
    become('standby');
    let n = 0;
    act(() => { root!.render(<StandbyGuard panelKey="log"><button type="button" className="b" onClick={() => { n++; }}>FILTER</button></StandbyGuard>); });
    act(() => { host!.querySelector<HTMLButtonElement>('.b')!.click(); });
    expect(n).toBe(1);
    expect(strip()).toBeNull();
    expect((['log', 'guide', 'showcheck', 'deckviewer', 'deckhistory', 'ndi', 'realtime', 'live'] as const).every((k) => panelPolicy(k) === 'view')).toBe(true);
    expect(Object.entries(PANEL_POLICY).filter(([, p]) => p === 'view').map(([k]) => k).sort()).toEqual(['cuecaller', 'deckhistory', 'deckviewer', 'guide', 'live', 'log', 'ndi', 'realtime', 'showcheck']);
  });
});

// ---------- SHOW CHECK (X20) ----------

const SINCE = 1792893600000;
function item(id: string, title: string, fix: ShowFix): ShowItem {
  return { key: itemKey(id, 'warning', []), id, area: 'PLAYBACK', severity: 'warning', title, detail: `${title} — what goes wrong on stage, in plain words.`, subjects: [], fix, since: SINCE, state: 'counted' };
}
function report(items: ShowItem[]): ShowReport {
  return { verdict: verdictOf(items), checkedAt: SINCE, deep: true, durationMs: 9, items, notChecked: [], checked: [], passed: 3, notApplicable: 0,
    factoryRoutes: 0, app: 'StruKture', platform: 'Windows', browser: false, hidden: false, show: 'Show' };
}
const loopOff: ShowFix = { label: 'LOOP OFF', help: 'Turn the transport\'s LOOP off — the song then plays through.', act: 'loop-off' };
const openTc: ShowFix = { label: 'OPEN SETTINGS › TIMECODE', help: 'Open Settings › TIMECODE, where the MTC output is set.', show: { settings: 'tc' } };
const connect: ShowFix = { label: 'CONNECT', help: 'Connect to Arena at the address ROUTING sends to.', act: 'arena-connect' };

describe('SHOW CHECK on a STANDBY (X20)', () => {
  it('only the fixes that show a view, and CONNECT, act; the others say why — and act again once LIVE', async () => {
    useProject.setState({ started: true, name: 'Show', path: '/show.struk' });
    act(() => { const r = report([item('loop', 'LOOP is on', loopOff), item('mtc', 'MTC output missing', openTc), item('arena', 'Arena not connected', connect)]); publishShowReport(r, chipOf(r)); });
    act(() => { root!.render(<StandbyGuard panelKey="showcheck"><div className="panel" data-panel-key="showcheck"><ShowCheckPanel /></div></StandbyGuard>); });
    become('standby');
    const btn = (label: string) => [...host!.querySelectorAll<HTMLButtonElement>('button.sc-btn')].find((b) => b.textContent === label)!;
    await vi.waitFor(() => expect(btn('LOOP OFF').getAttribute('aria-disabled')).toBe('true'));
    expect(btn('LOOP OFF').getAttribute('data-help-disabled')).toBe(STANDBY_RUNS_THERE);
    expect(resolveHoverHelp(btn('LOOP OFF'))).toMatchObject({ disabled: true, disabledReason: STANDBY_RUNS_THERE });
    expect(btn('OPEN SETTINGS › TIMECODE').hasAttribute('aria-disabled')).toBe(false);
    expect(btn('CONNECT').hasAttribute('aria-disabled')).toBe(false);
    act(() => { btn('LOOP OFF').click(); btn('OPEN SETTINGS › TIMECODE').click(); btn('CONNECT').click(); });
    await vi.waitFor(() => expect(calls.fix).toEqual(['arena-connect']));
    await vi.waitFor(() => expect(calls.show).toContainEqual({ settings: 'tc' }));
    expect(lines().some((l) => l.startsWith(`info: ${STANDBY_RUNS_THERE}`))).toBe(true);
    become('live');
    await vi.waitFor(() => expect(btn('LOOP OFF').hasAttribute('aria-disabled')).toBe(false));
    expect(btn('LOOP OFF').hasAttribute('data-help-disabled')).toBe(false);
    act(() => { btn('LOOP OFF').click(); });
    await vi.waitFor(() => expect(calls.fix).toEqual(['arena-connect', 'loop-off']));
  });
});

// ---------- Settings ----------

describe('Settings on a STANDBY', () => {
  const rowOf = (label: string) => [...host!.querySelectorAll<HTMLElement>('.st-row')].find((r) => r.querySelector('.lbl')?.textContent === label)!;
  const openTab = (tab: 'osc' | 'audio' | 'look' | 'backup') => { act(() => { useApp.setState({ settingsOpen: true, stTab: tab }); root!.render(<SettingsOverlay />); }); };
  const HOVER = 'STANDBY — MAIN-PC is LIVE: change this there; it is copied here by itself';

  it('the project rows are shown locked with the STANDBY hover; THIS COMPUTER rows stay; RESET DEFAULTS waits', () => {
    become('standby');
    openTab('osc');
    const natOsc = useSettings.getState().set.natOsc;
    const lockedPublish = rowOf('Publish all realtime lanes').querySelector<HTMLElement>('.st-locked')!;
    expect(lockedPublish.getAttribute('data-help-disabled')).toBe(HOVER);
    expect(resolveHoverHelp(lockedPublish)).toMatchObject({ disabled: true, disabledReason: HOVER });
    act(() => { rowOf('Publish all realtime lanes').querySelector<HTMLElement>('.toggle')!.click(); lockedPublish.click(); });
    expect(useSettings.getState().set.natOsc).toBe(natOsc);
    expect(rowOf('Send interval').querySelector('.st-locked')).not.toBeNull();
    expect(host!.querySelectorAll('.st-locked').length).toBeGreaterThan(5);                  // the destinations too
    // the target of Mirror every outgoing message is this computer's
    expect(rowOf('Mirror every outgoing message').querySelector('.st-locked')).toBeNull();
    const mirror = useSettings.getState().set.mirrorOn;
    act(() => { rowOf('Mirror every outgoing message').querySelector<HTMLElement>('.toggle')!.click(); });
    expect(useSettings.getState().set.mirrorOn).toBe(!mirror);
    expect(rowOf('Mirror host').querySelector('.st-locked')).toBeNull();
    const reset = host!.querySelector<HTMLElement>('.st-reset')!;
    expect(reset.getAttribute('aria-disabled')).toBe('true');
    expect(reset.getAttribute('data-help-disabled')).toBe(HOVER);
    const interval = useSettings.getState().set.oscMs;
    act(() => { useSettings.getState().update('oscMs', interval + 10); });
    act(() => { reset.click(); });
    expect(useSettings.getState().set.oscMs).toBe(interval + 10);
    // AUDIO and MIDI are this computer's whole; LOOK and BACKUP are this computer's tabs
    for (const tab of ['audio', 'look'] as const) { openTab(tab); expect([tab, host!.querySelectorAll('.st-locked').length]).toEqual([tab, 0]); }
    // (Settings › BACKUP locks one row of its own: this computer's designation, while it is paired)
    openTab('backup');
    expect([...host!.querySelectorAll('.st-locked')].map((el) => el.getAttribute('data-help-disabled'))).toEqual(['Paired with MAIN-PC — switch BACKUP off to change it']);
  });

  it('LIVE, or BACKUP off: nothing is locked', () => {
    become('live');
    openTab('osc');
    expect(host!.querySelectorAll('.st-locked').length).toBe(0);
    expect(host!.querySelector('.st-reset')!.hasAttribute('aria-disabled')).toBe(false);
    become('off');
    openTab('osc');
    expect(host!.querySelectorAll('.st-locked').length).toBe(0);
  });
});
