import { registerRef } from '@/engine/tick';
import { useCommitFrame } from './commitFrame';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { fitTopBar } from './topBarFit';
import { type PanelKey } from '@/dock/tree';
import { allPresetKeys, useApp } from '@/store/app';
import { useLog } from '@/log/log';
import { useProject } from '@/engine/projectStore';
import { openAbout, useAppInfo } from '@/engine/appInfo';
import { fmtShort } from '@/time/smpte';
import { wsSize, wsX, wsY } from './wsRef';
import { openShortcuts } from './KeyboardShortcutsDialog';
import { AddPanelMenu } from './AddPanelMenu';
import { ShowCheckChip } from './ShowCheckChip';
import { BackupChip } from './BackupChip';
import { setMcpFollow, useMcp } from '@/engine/mcpStore';
import { usePrefs } from '@/persist/prefs';

/**
 * The BPM readout the frame loop writes, handed over by one ref callback made once: an inline `(el) => registerRef(…)` is a
 * new function every render, so React detaches it (null) and attaches the new one, and every registerRef marks every
 * canvas of the app dirty — an autosave (the • going away), the first edit after it and every flushed log error each
 * repainted the whole app (~2 s with a 200k-key KEYFRAMES lane on screen).
 */
const refTopBpm = (el: HTMLElement | null) => registerRef('top_bpm', el);

/**
 * What models are doing over MCP [0.29.0]: the last call (green, amber when it was refused) with a pulse on each new one,
 * from a model's first call on. Clicking it opens the LOG on the MCP lines; FOLLOW is Settings › MCP › FOLLOW THE MODEL.
 * Its own component and subscription: a call re-renders this chip, never the bar (whose commits repaint canvases).
 */
function McpActivity() {
  const recent = useMcp((s) => s.recent);
  const follow = usePrefs((s) => s.mcpFollow);
  const last = recent[0];
  if (!last) return null;
  const openLog = () => {
    const app = useApp.getState();
    app.setLogQ('mcp');
    const { w, h } = wsSize(); app.addPanel('log', w, h);
    if (useApp.getState().dock.floats.log) useApp.getState().focusFloat('log');
  };
  const title = `What models did over MCP — click for the LOG (filtered to mcp)\n${recent.slice(0, 6).map((r) => `${new Date(r.t).toLocaleTimeString()}  ${r.tool} · ${r.ok ? `${r.ms} ms` : `refused: ${r.detail}`}`).join('\n')}`;
  return (
    <div className={`mcpchip${last.ok ? '' : ' warn'}`}>
      <span className="mcpcall" title={title} onClick={openLog}><span key={last.t} className="mcpdot" />MCP · {last.tool}</span>
      <span className={`mcpfollow${follow ? ' on' : ''}`} onClick={() => setMcpFollow(!follow)}
        title={follow ? 'FOLLOW THE MODEL is on: what a model writes is brought into view (its panel opened, the lane, cue, route or move selected) and the LOG stays in view while it works · click: off' : 'FOLLOW THE MODEL is off: model edits land without moving your view · click: on'}>FOLLOW</span>
    </div>
  );
}

export function TopBar() {
  const ready = useApp((s) => s.ready);
  const preset = useApp((s) => s.preset);
  const userLayouts = useApp((s) => s.userLayouts);
  const dock = useApp((s) => s.dock);
  const song = useApp((s) => s.songs[s.activeSong]);
  const drawer = useApp((s) => s.drawer);
  const addMenu = useApp((s) => s.addMenu);
  const choosePreset = useApp((s) => s.choosePreset);
  const openPresetMenu = useApp((s) => s.openPresetMenu);
  const toggleAddMenu = useApp((s) => s.toggleAddMenu);
  const toggleDrawer = useApp((s) => s.toggleDrawer);
  const openSettings = useApp((s) => s.openSettings);
  const addPanel = useApp((s) => s.addPanel);
  const panelTrigger = useRef<HTMLButtonElement>(null);
  const errCount = useLog((s) => s.errCount);
  const projName = useProject((s) => s.name);
  const projStarted = useProject((s) => s.started);
  const projDirty = useProject((s) => s.dirty);
  // Every commit of this bar used to repaint every canvas on the next frame (the readout handed over again), and other
  // drawers came to rely on it — a CUE SHEET row click seeks while paused and opens a cue card (dock), and that frame drew
  // the spectrum, the LYRICS word and LIVE at the new time. So a commit still asks for it, but for those whose only news
  // is the log's error count or the project's unsaved flag: no drawer reads either (the ERR pill and the • are this bar's
  // DOM), a log flush is a timer of its own (log.ts), and the dirty flag flips only on the FIRST edit after a save — the
  // same edit made when already unsaved never re-rendered this bar, so no edit can have depended on it. A save keeps its
  // frame only when the name or `started` changes (open, Save As to a new name); a save in place, or a Save As to a new
  // path under the same name, flips the • alone and skips it — the path feeds only the song block's title tooltip (DOM,
  // read via getState, no subscription), no drawer reads it. A commit the App re-rendered (+ PANEL, a song, analysis steps)
  // re-renders the transport bar too, which gives that frame itself.
  const inputs = [ready, preset, userLayouts, dock, song, drawer, addMenu, projName, projStarted, choosePreset, openPresetMenu, toggleAddMenu, toggleDrawer, openSettings, addPanel];
  // (useCommitFrame: such a commit gets its frame when the next tick finds the paused spectrum and LYRICS showing another
  // time than the playhead's — after a paused seek or scrub, which mark nothing dirty; a setting a drawer reads asks for
  // its own — tick's DRAWN_SETTINGS)
  useCommitFrame(inputs, [errCount, projDirty]);

  const projectLabel = projStarted ? `${projName || 'Untitled show'}${projDirty ? ' •' : ''}` : '';
  const songName = song ? song.name : projStarted ? projName || 'Untitled show' : '—';
  const songMeta = !song
    ? (projStarted ? 'add a song from SET LIST' : 'create or open a project')
    : !ready ? 'analyzing…'
      : song.loading ? `loading audio…${projectLabel ? ` · ${projectLabel}` : ''}`
        : song.missing ? `⚠ NO AUDIO · Relink audio… in SET LIST${projectLabel ? ` · ${projectLabel}` : ''}`
        : `WAV · ${song.dur != null ? fmtShort(song.dur) : '—'} · ${song.bpm ?? '—'} BPM${projectLabel ? ` · ${projectLabel}` : ''}`;
  const working = !!song && !ready;

  const open = (key: PanelKey) => {
    const { w, h } = wsSize(); addPanel(key, w, h);
    if (useApp.getState().dock.floats[key]) useApp.getState().focusFloat(key);
    panelTrigger.current?.focus();
  };

  // ---- the bar fits itself [0.59.10] (topBarFit.ts): the levels shell.css defines, then » +N for the tabs left over
  const barRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const [hidden, setHidden] = useState<string[]>([]);
  const [moreOpen, setMoreOpen] = useState(false);
  const presetNow = useRef(preset);
  presetNow.current = preset;
  const fitNow = useRef(() => {});
  fitNow.current = () => {
    const bar = barRef.current;
    const r = bar ? fitTopBar(bar, presetNow.current) : null;
    if (r) setHidden((h) => (h.join('\n') === r.hidden.join('\n') ? h : r.hidden));
  };
  // what this bar renders changed its widths: the tabs, the song block, the ERR pill
  useLayoutEffect(() => { fitNow.current(); }, [preset, userLayouts, songName, songMeta, errCount > 0, working, hidden]);
  // its room changed (the window), or the right side's width did (the SHOW CHECK, MCP and BACKUP chips change on their
  // own); measured on the next frame, never inside the observer's own callback — or 150 ms on, when no frame comes (a
  // minimised window, which gets no frames, can still be resized)
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    let timer = 0;
    // (only what is scheduled is cancelled: the app's frame loop has its own frame pending)
    const drop = () => { if (raf) cancelAnimationFrame(raf); if (timer) clearTimeout(timer); raf = 0; timer = 0; };
    const run = () => { drop(); fitNow.current(); };
    const later = () => { if (raf || timer) return; raf = requestAnimationFrame(run); timer = window.setTimeout(run, 150); };
    const ro = new ResizeObserver(later);
    ro.observe(bar);
    const right = bar.querySelector('.topright');
    if (right) ro.observe(right);
    void document.fonts?.ready.then(later);
    return () => { ro.disconnect(); drop(); };
  }, []);
  // » +N's menu closes on a click elsewhere, Escape, or when every tab has room again
  useEffect(() => {
    if (!moreOpen) return;
    const down = (e: MouseEvent) => { if (!moreRef.current?.contains(e.target as Node)) setMoreOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMoreOpen(false); };
    document.addEventListener('mousedown', down, true);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down, true); document.removeEventListener('keydown', key); };
  }, [moreOpen]);
  useEffect(() => { if (!hidden.length) setMoreOpen(false); }, [hidden.length]);

  return (
    <div className="topbar" ref={barRef}>
      <div className="brand">
        <div className="logo" title="About StruKture" style={{ cursor: 'pointer' }} onClick={() => openAbout()}>S</div>
        <div className="wordmark">STRUKTURE</div>
      </div>
      <div className="vsep" />
      <div className="songblock" title={projStarted ? useProject.getState().path : undefined}>
        <div className="songname">{songName}</div>
        <div className="songmeta">{songMeta}</div>
      </div>
      <div className="tabs">
        {allPresetKeys(userLayouts).map((k) => (
          <div key={k} data-tab={k} className={`tab${preset === k ? ' active' : ''}${hidden.includes(k) ? ' tab-out' : ''}`} title="right-click: save / manage layout"
            onClick={() => choosePreset(k)}
            onContextMenu={(e) => {
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              openPresetMenu(k, wsX(r.left), wsY(r.bottom) + 4);
            }}>
            {k}<span className="dot">{userLayouts[k] ? '●' : ''}</span>
          </div>
        ))}
      </div>
      {hidden.length > 0 && (
        <div className="tabmore" ref={moreRef}>
          <div className="tab tab-more" onClick={() => setMoreOpen((o) => !o)} aria-haspopup="menu" aria-expanded={moreOpen}
            data-help-title="MORE TABS" data-help={`The workspace tab${hidden.length === 1 ? '' : 's'} the bar has no room for: ${hidden.join(', ')}. Click for ${hidden.length === 1 ? 'it' : 'them'} — a wider window shows ${hidden.length === 1 ? 'it' : 'them'} in the bar again. The tab you are on always stays in the bar.`}>
            » +{hidden.length}
          </div>
          {moreOpen && (
            <div className="tabmore-menu" role="menu">
              {hidden.map((k) => (
                <div key={k} role="menuitem" className="tabmore-item" title="right-click: save / manage layout"
                  onClick={() => { setMoreOpen(false); choosePreset(k); }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setMoreOpen(false);
                    const r = e.currentTarget.getBoundingClientRect();
                    openPresetMenu(k, wsX(r.left), wsY(r.bottom) + 4);
                  }}>
                  {k}{userLayouts[k] ? <span className="dot">●</span> : null}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="topright">
        {/* BACKUP [0.43.0]: LIVE / STANDBY first — its own component and subscription (a status re-renders the chip alone) */}
        <BackupChip version={useAppInfo.getState().version} />
        <div><span className="dim">BPM</span> <span className="val" ref={refTopBpm}>{ready && song?.bpm != null ? song.bpm : '—'}</span></div>
        <div className="statusrow">
          <div className="statusdot" style={{ background: working ? '#ffc94d' : '#6ee7b7' }} />
          <span className="statuslabel">{working ? 'WORKING' : song ? 'ANALYZED' : 'READY'}</span>
        </div>
        <ShowCheckChip />
        {errCount > 0 && <div className="errpill" title="Open log" onClick={() => open('log')}>{errCount} ERR</div>}
        <McpActivity />

        <div style={{ position: 'relative' }}>
          <button type="button" id="add-panel-trigger" ref={panelTrigger} className={`topbtn${addMenu ? ' on' : ''}`} onClick={toggleAddMenu}
            aria-haspopup="dialog" aria-expanded={addMenu} aria-controls={addMenu ? 'add-panel-menu' : undefined} aria-label="Add panel">+<span className="tb-long"> PANEL</span></button>
          {addMenu && <AddPanelMenu dock={dock} onOpen={open} onClose={(restoreFocus) => { useApp.getState().closeMenus(); if (restoreFocus) panelTrigger.current?.focus(); }} />}
        </div>
        <div className={`topbtn set${drawer ? ' on' : ''}`} onClick={toggleDrawer} title="SET LIST">☰<span className="tb-long"> SET LIST</span></div>
        <button type="button" className="topbtn ks-help" aria-label="Help — keyboard shortcuts" title="Search keyboard shortcuts by key, command or editor (F1)" data-help="Open the searchable keyboard shortcut reference. Filter by editor or type a key or action. F1 opens it too; Esc returns to your work." onClick={openShortcuts}><span className="tb-long">HELP</span></button>
        <div className="gear" title="Settings" onClick={() => openSettings(true)}>⚙︎</div>
      </div>
    </div>
  );
}
