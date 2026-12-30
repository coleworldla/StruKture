/**
 * Bringing a model's work into view: the `show` tool, and FOLLOW THE MODEL (Settings › MCP), which shows what each write
 * changed. Everything here is a view change made with the calls the panels make — no edit, no undo step, nothing dirty.
 * Modules are imported inside the functions, as in mcpReuse: importing the registry never reads a store.
 */
import type { PanelKey } from '@/dock/tree';
import type { SettingsTab } from '@/settings/settings';
import type { LibraryFocus } from './viewFocus';
import type { UnrealRow } from './unrealProtocol';

export interface ShowTarget {
  /** a panel to open (as a floating panel) or bring forward */
  panel?: PanelKey;
  /** a KEYFRAMES lane id of the active song: selected and scrolled into view */
  lane?: string;
  /** a cue id of the active song: selected in CUE SHEET (the playhead stays: a seek would reach the transport apps) */
  cue?: string;
  /** a beat span framed in KEYFRAMES (or WAVEFORM when that is the panel) */
  fromBeat?: number;
  toBeat?: number;
  /** a Settings tab to open */
  settings?: SettingsTab;
  /** LOG: the text the LOG filters on */
  logFilter?: string;
  /** MOVE LIBRARY: a tab and collection, an entry selected in it [0.31.0] */
  move?: LibraryFocus;
  /** ROUTING: a route id — its row flashes and scrolls into view [0.31.0] */
  route?: string;
  /** USER GUIDE: a section anchor (get_guide's ids) it opens at [0.33.2] */
  guide?: string;
  /** SET LIST: '' opens the drawer; a song id opens that song's ⋯ menu in it [0.39.0] */
  setList?: string;
  /** with a song id in `setList`: its TC OFFSET field too, ready to type [0.39.0] */
  setListTc?: boolean;
  /** UNREAL BRIDGE: one of its rows, scrolled into view and flashed [0.41.0] */
  unrealRow?: UnrealRow;
  /** BLENDER BRIDGE: the same [0.72.0] */
  blenderRow?: UnrealRow;
  /** a KEYFRAMES group of the active song [0.49.0]: every group above it opened, its header scrolled into view */
  kfGroup?: string;
}

export interface ShowReport { opened: PanelKey[]; focused: PanelKey[]; lane?: string; kfGroup?: string; cue?: string; framed?: { fromBeat: number; toBeat: number; panel: PanelKey }; settings?: SettingsTab; move?: LibraryFocus; route?: string; guide?: string; setList?: string; unrealRow?: UnrealRow; blenderRow?: UnrealRow; notes: string[] }

/**
 * Open or bring forward a panel. `follow` (FOLLOW THE MODEL) leaves a docked panel alone while the user has another one
 * maximised; `show` asks for the panel, so it un-maximises like + PANEL does.
 */
async function openPanel(key: PanelKey, follow: boolean, r: ShowReport): Promise<void> {
  const { useApp } = await import('@/store/app');
  const { hasPanel } = await import('@/dock/tree');
  const { wsSize } = await import('@/shell/wsRef');
  const app = useApp.getState();
  const floating = !!app.dock.floats[key];
  const docked = hasPanel(app.dock.layout, key);
  const { w, h } = wsSize();
  if (floating) { app.focusFloat(key); r.focused.push(key); return; }
  if (docked) {
    const max = app.dock.maxPanel;
    if (max && max !== key) { if (follow) return; app.addPanel(key, w, h); }   // addPanel on an open panel un-maximises
    r.focused.push(key);
    return;
  }
  const max = app.dock.maxPanel;
  app.addPanel(key, w, h);
  // addPanel un-maximises; FOLLOW keeps the operator's maximised panel (floats show over it anyway)
  if (follow && max) useApp.setState((s) => ({ dock: { ...s.dock, maxPanel: max } }));
  if (useApp.getState().dock.floats[key]) useApp.getState().focusFloat(key);
  r.opened.push(key);
}

/**
 * FOLLOW THE MODEL keeps the LOG in view while a model writes [0.31.0, 0.41.0]: a write while the LOG is closed opens it as
 * a small floating panel in the workspace's bottom-right corner (the operator's filter and a maximised panel stay as they
 * are); a write brings a floating LOG forward — before the write's own panel, which then shows over it. A docked LOG is
 * already in view. A read never opens or raises the LOG: at most a model's first read opens its own panel, once a
 * session (FOLLOW in mcp.ts), a read polled again and again moves nothing, and a read with `quiet: true` changes no view.
 */
export async function followLog(write: boolean): Promise<'opened' | 'raised' | null> {
  const { useApp } = await import('@/store/app');
  const { hasPanel } = await import('@/dock/tree');
  const app = useApp.getState();
  if (hasPanel(app.dock.layout, 'log')) return null;
  const f = app.dock.floats.log;
  if (f) { if (write && f.z !== app.dock.zTop) { app.focusFloat('log'); return 'raised'; } return null; }
  const { wsSize } = await import('@/shell/wsRef');
  const { w: W, h: H } = wsSize();
  const max = app.dock.maxPanel;
  app.addPanel('log', W, H);
  const w = Math.round(Math.min(460, Math.max(280, W * 0.36))), h = Math.round(Math.min(240, Math.max(150, H * 0.3)));
  const now = useApp.getState();
  now.resizeFloat('log', w, h);
  now.moveFloat('log', Math.max(0, W - w - 12), Math.max(0, H - h - 12));
  if (max) useApp.setState((s) => ({ dock: { ...s.dock, maxPanel: max } }));
  return 'opened';
}

/** One frame later, once a just-opened KEYFRAMES has its canvas: scroll the lane into view. */
const later = (fn: () => void) => { try { requestAnimationFrame(() => requestAnimationFrame(fn)); } catch { setTimeout(fn, 32); } };

export async function showInApp(t: ShowTarget, opts: { follow?: boolean } = {}): Promise<ShowReport> {
  const follow = !!opts.follow;
  const r: ShowReport = { opened: [], focused: [], notes: [] };
  const { useApp } = await import('@/store/app');
  const { E } = await import('./state');
  const { markDirty } = await import('./tick');
  const panel = t.panel ?? (t.lane || t.kfGroup ? 'keyframes' : t.cue ? 'cuesheet' : t.fromBeat !== undefined ? 'keyframes' : t.move ? 'library' : t.route ? 'routing' : t.guide !== undefined ? 'guide' : t.unrealRow ? 'unreal' : t.blenderRow ? 'blender' : undefined);
  if (panel) await openPanel(panel, follow, r);
  if (t.setList !== undefined) {
    // toggleDrawer would close the song menus it opens with, and setSongMenu clears the TC field of another song: in this order
    if (!useApp.getState().drawer) useApp.setState({ drawer: true, addMenu: false });
    const i = t.setList ? useApp.getState().songs.findIndex((s) => s.id === t.setList) : -1;
    if (t.setList && i < 0) r.notes.push(`no song ${t.setList} in the set list`);
    else {
      if (i >= 0) {
        useApp.getState().setSongMenu(i);
        if (t.setListTc) useApp.getState().setTcEditSong(i);
      }
      r.setList = t.setList;
    }
  }
  if (t.guide !== undefined) {
    const { focusGuide } = await import('./viewFocus');
    focusGuide(t.guide);
    r.guide = t.guide;
  }
  if (t.unrealRow) {
    const { focusUnrealRow } = await import('./viewFocus');
    focusUnrealRow(t.unrealRow);
    r.unrealRow = t.unrealRow;
  }
  if (t.blenderRow) {
    const { focusBlenderRow } = await import('./viewFocus');
    focusBlenderRow(t.blenderRow);
    r.blenderRow = t.blenderRow;
  }
  if (t.move) {
    const { focusLibrary } = await import('./viewFocus');
    focusLibrary(t.move);
    r.move = { ...t.move };
  }
  if (t.route) {
    const { mappings, routeActive } = await import('./routing');
    const m = mappings().find((x) => x.id === t.route);
    if (!m) r.notes.push(`no route ${t.route}`);
    else {
      const { focusRoute } = await import('./viewFocus');
      if (!routeActive(m, E.songId || null)) r.notes.push(`route ${m.id} belongs to another song: ROUTING shows it while that song is active`);
      focusRoute(m.id);
      r.route = m.id;
    }
  }
  if (t.lane) {
    if (!E.kfTracks.some((x) => x.id === t.lane)) r.notes.push(`no lane ${t.lane} on the active song`);
    else {
      // the app picked it, not the user: F from another panel keys only a lane the user chose
      useApp.getState().setKfSelAuto(t.lane);
      r.lane = t.lane;
      const id = t.lane;
      later(() => { void import('./drawKf').then((m) => { m.kfRevealTrack(id); markDirty(); }); });
    }
  }
  if (t.kfGroup) {
    if (!E.kfGroups.some((g) => g.id === t.kfGroup)) r.notes.push(`no group ${t.kfGroup} on the active song`);
    else {
      const id = t.kfGroup;
      const { openGroupsAbove } = await import('./kfGroupEdits');
      openGroupsAbove({ group: id });
      r.kfGroup = id;
      later(() => { void import('./drawKf').then((m) => { m.kfRevealGroup(id); markDirty(); }); });
    }
  }
  if (t.cue) {
    const c = E.cues.find((x) => x.id === t.cue);
    if (!c) r.notes.push(`no cue ${t.cue} on the active song`);
    else {
      // selected only: a seek would send seek to every transport app (LightAct, Resolume) — the show, not the view
      E.cueSel = c.id;
      // CUE SHEET re-renders on its rev; bumpCues would mark the song unsaved for a selection
      const { useCues } = await import('./cues');
      useCues.setState((s) => ({ rev: s.rev + 1 }));
      markDirty();
      r.cue = c.id;
    }
  }
  if (t.fromBeat !== undefined && t.toBeat !== undefined) {
    if (!E.A) r.notes.push('no analysed song is active — nothing to frame');
    else if (panel === 'waveform') {
      const { beatToSeconds } = await import('./tempoMap');
      const a = beatToSeconds(E.A, t.fromBeat), b = beatToSeconds(E.A, t.toBeat);
      const app = useApp.getState();
      app.setWfFollow(false);
      E.wfCenter = (a + b) / 2;
      app.setWfZoom(Math.max(1, Math.min(800, E.A.dur / Math.max(0.05, b - a))));
      markDirty();
      r.framed = { fromBeat: t.fromBeat, toBeat: t.toBeat, panel: 'waveform' };
    } else {
      const { kfFrameBeats } = await import('./kfView');
      const frame = () => { kfFrameBeats(t.fromBeat!, t.toBeat!); markDirty(); };
      if (r.opened.includes('keyframes')) later(frame); else frame();
      r.framed = { fromBeat: t.fromBeat, toBeat: t.toBeat, panel: 'keyframes' };
      if (panel && panel !== 'keyframes') r.notes.push('the range is framed in KEYFRAMES (TIMELINE keeps its own view)');
    }
  }
  if (t.logFilter !== undefined) { useApp.getState().setLogQ(t.logFilter); if (!panel) await openPanel('log', follow, r); }
  if (t.settings) { const app = useApp.getState(); app.setSettingsTab(t.settings); app.openSettings(true); r.settings = t.settings; }
  return r;
}
