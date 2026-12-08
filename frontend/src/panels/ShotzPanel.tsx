/**
 * SHOTZ [0.61.0]: camera cuts for SHOTZ, worked out with a model that hears the music. The active song as StruKture
 * knows it (sections, lyric lines) above SHOTZ's cut list for it and the PROPOSED cuts - a model's (shotz_propose_cuts)
 * or the operator's own - with what the model HEARD; the operator changes any proposed cut (camera, transition, on / off)
 * and SEND TO SHOTZ writes them into SHOTZ's cut list through SHOTZ's control link: added to its cuts, or in place of
 * the ones in the stretch they cover. Nothing reaches SHOTZ before that click. A click on the strip locates the song.
 * The rules are in engine/shotzCuts.ts, the state in engine/shotzPanelStore.ts.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/store/app';
import { useSections } from '@/engine/sections';
import { useSettings } from '@/settings/settings';
import { E, songDataFor } from '@/engine/state';
import { now, scrubStart, seekTo, useTransport } from '@/engine/clock';
import { cv, drawLane, drawLyricsLane, timelineLanes } from '@/engine/draw';
import { setShotzHeight, SHOTZ_LANE_MAX, SHOTZ_LANE_MIN, usePrefs } from '@/persist/prefs';
import { uiZoom } from '@/shell/uiScale';
import { registerFrameHook } from '@/engine/tick';
import { log } from '@/log/log';
import {
  activeSong, addProposedCut, askPrompt, clearProposal, clock, editProposedCut, proposalOf, refreshShotz, removeProposedCut, runsFor, sendPreview, sendToShotz, setShotzCutCamera, songDuration, useShotzPanel, type SendMode,
} from '@/engine/shotzPanelStore';
import { proposalWarnings, viewTimeLabel } from '@/engine/shotzCuts';
import './shotzPanel.css';

/** One colour per camera number (DARK skin; the JSX runtime maps inline colours to the skin) */
const CAM_COLOURS = ['#4f8cff', '#ff8a3d', '#3ddc97', '#c77dff', '#ffd23d', '#ff4f7a', '#3dd6ff', '#a0e85b', '#ff9ad5', '#9ab0ff'];
const camColour = (n: number) => CAM_COLOURS[(Math.max(1, n) - 1) % CAM_COLOURS.length];
const TRANSITIONS = ['cut', 'mix 6', 'mix 12', 'mix 25', 'dip 12', 'wipe 12'];

export function ShotzCaption() {
  const st = useShotzPanel();
  if (st.status === 'ok' && st.show) return <span className="pcap small">{st.show.name}{st.show.armed ? ' · ARMED' : ''} · {st.cameras.length} cameras</span>;
  return <span className="pcap small">camera cuts for SHOTZ, with a model that hears the music</span>;
}

function LinkStrip() {
  const st = useShotzPanel();
  const song = activeSong();
  const tone = st.status === 'ok' ? (st.show?.armed ? 'warn' : 'ok') : st.status === 'checking' ? 'wait' : st.status === 'problem' ? 'bad' : 'idle';
  const text = st.status === 'ok' && st.show
    ? `SHOTZ · ${st.show.name}${st.show.unsaved ? ' (unsaved)' : ''} · ${st.cameras.length} cameras · ${st.show.armed ? 'ARMED — it takes no edits' : 'not ARMED'}`
    : st.status === 'checking' ? 'reading SHOTZ…' : st.problem?.message ?? 'SHOTZ not read yet';
  return (
    <div className="szp-strip">
      <span className={`szp-dot szp-${tone}`} />
      <span className="szp-strip-text" data-help-title="SHOTZ" data-help="What StruKture last read through SHOTZ's control link: the open show, its cameras, and whether it is ARMED (live: SHOTZ takes no edits then). The link is SHOTZ's own (SHOTZ 0.1.29 and later, switched on in its control-link.json); StruKture finds its port and token there.">{text}</span>
      {song && <span className="szp-strip-song" data-help-title="The song" data-help="The active song, and the SHOTZ song that is it — matched by StruKture's own song id, which SHOTZ keeps on every song it imported from StruKture. Switch songs in the set list.">{song.name}{st.song?.songId === song.id ? (st.song.shotzId ? ` → SHOTZ "${st.song.detail?.title}"${st.song.detail?.track ? ` (track ${st.song.detail.track})` : ''}` : ` — ${st.song.why}`) : ''}</span>}
      <button className="szp-btn" disabled={st.busy !== null} onClick={() => void refreshShotz({ songsAgain: true })} data-help-title="REFRESH" data-help="Read SHOTZ again: the show, its cameras, which SHOTZ song is which StruKture song, and this song's cut list. Do it after changing the cut list in SHOTZ.">{st.busy === 'refresh' ? 'READING…' : '↻ REFRESH'}</button>
    </div>
  );
}

/** The song as rows over time: sections, lyric lines, SHOTZ's cuts, the proposed cuts, the heard moments, the playhead. */
interface View { songId: string; start: number; span: number }
/** The panel's lanes and their default heights (px); each is resized from the bottom edge of its name, as in TIMELINE. */
const LANES = [
  { key: 'WAVEFORM', def: 120, help: 'The song\'s waveform with the grid\'s beats and bars — TIMELINE\'s own drawing.' },
  { key: 'SECTIONS', def: 26, help: 'The song\'s sections in StruKture.' },
  { key: 'LYRICS', def: 104, help: 'The lyrics as TIMELINE draws them: each line as a card, and its words when you zoom in (DETAIL).' },
  { key: 'IN SHOTZ', def: 40, help: 'The cut list SHOTZ holds now for this song: each camera from its cut to the next. Right-click a shot to change its camera — in SHOTZ, at once (one undo step there; not while ARMED).' },
  { key: 'PROPOSED', def: 40, help: 'The proposed cuts, as dashed ghosts with their reasons. Right-click one to change its camera; SEND TO SHOTZ takes it.' },
  { key: 'HEARD', def: 26, help: 'The moments the model heard and named.' },
] as const;
type LaneKey = typeof LANES[number]['key'];
/** The right-click camera menu on a shot: IN SHOTZ (changed in SHOTZ at once) or PROPOSED (changed in the proposal). */
interface CamMenu { x: number; y: number; lane: 'shotz' | 'proposed'; title: string; current: number; pick: (camera: number) => void }
/** TIMELINE's view rule: at least 4 s (or the whole of a shorter song), never past either end. */
function clampView(len: number, start: number, span: number): { start: number; span: number } {
  const total = Math.max(0.001, len);
  const safe = Number.isFinite(span) ? Math.max(Math.min(4, total), Math.min(total, span)) : total;
  return { start: Math.max(0, Math.min(total - safe, Number.isFinite(start) ? start : 0)), span: safe };
}
/** A ruler step that gives about eight labels over the view. */
function rulerStep(span: number): number {
  for (const s of [0.5, 1, 2, 5, 10, 15, 30, 60, 120]) if (span / s <= 10) return s;
  return 300;
}
const timeLabel = (t: number) => { const r = Math.round(t * 10) / 10; return `${Math.floor(r / 60)}:${(r % 60).toFixed(r % 1 ? 1 : 0).padStart(r % 1 ? 4 : 2, '0')}`; };

/**
 * The song over time, moved like the TIMELINE panel: Ctrl + wheel zooms at the mouse, Shift + wheel (or a sideways
 * trackpad swipe) and Alt / middle-button drag pan, a click or drag scrubs the playhead, FOLLOW keeps it in the middle
 * while the song plays. Rows: the waveform (TIMELINE's own drawing) with the grid's bars, sections, lyric lines, SHOTZ's
 * cuts, the proposed cuts and what the model heard.
 */
function SongView({ songId, len }: { songId: string; len: number }) {
  useShotzPanel((s) => s.proposals[songId]);
  useShotzPanel((s) => s.song);
  const cameras = useShotzPanel((s) => s.cameras);
  // the waveform is drawn in the scheme's colours, under SECTIONS in the sections' [0.62.1]: either changing repaints it
  const sectionsRev = useSections((x) => x.rev);
  const scheme = useSettings((s) => s.set.scheme);
  useApp((a) => a.analysisRev);
  const [stored, setStored] = useState<View>({ songId, start: 0, span: Infinity });
  const [follow, setFollow] = useState(true);
  const v = stored.songId === songId ? clampView(len, stored.start, stored.span) : clampView(len, 0, len);
  const live = useRef({ v, follow, len });
  live.current = { v, follow, len };
  const stage = useRef<HTMLDivElement>(null);
  const wave = useRef<HTMLCanvasElement>(null);
  const lyr = useRef<HTMLCanvasElement>(null);
  const saved = usePrefs((x) => x.shotzHeights);
  const [resizing, setResizing] = useState<{ key: LaneKey; h: number } | null>(null);
  const laneH = (key: LaneKey): number => (resizing?.key === key ? resizing.h : saved[key] ?? LANES.find((l) => l.key === key)!.def);
  const head = useRef<HTMLDivElement>(null);
  const active = () => activeSong()?.id === songId;
  const armed = useShotzPanel((s) => s.show?.armed === true);
  const [menu, setMenu] = useState<CamMenu | null>(null);
  const openMenu = (e: ReactMouseEvent, m: Omit<CamMenu, 'x' | 'y'>) => {
    e.preventDefault(); e.stopPropagation();
    const h = 58 + cameras.length * 24;
    setMenu({ ...m, x: Math.max(4, Math.min(window.innerWidth - 236, e.clientX)), y: Math.max(4, Math.min(window.innerHeight - h, e.clientY)) });
  };
  useEffect(() => {
    if (!menu) return;
    const dismiss = (e: globalThis.PointerEvent) => { if (!(e.target as Element).closest('.szp-menu')) setMenu(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', key); };
  }, [menu]);
  useEffect(() => setMenu(null), [songId]);

  const setView = useCallback((start: number, span: number) => {
    const n = clampView(live.current.len, start, span);
    live.current.v = n;
    setStored({ songId, ...n });
  }, [songId]);
  const zoomAt = useCallback((span: number, fraction: number) => {
    const c = live.current.v;
    const n = clampView(live.current.len, 0, span);
    setView(c.start + c.span * fraction - n.span * fraction, n.span);
  }, [setView]);
  const stopFollow = useCallback(() => { live.current.follow = false; setFollow(false); }, []);

  // the waveform and the bars, for the view (TIMELINE's drawLane; the active song's analysis)
  const paint = useCallback(() => {
    const c = cv(wave.current);
    if (!c || !active() || !E.A) return;
    const { start, span } = live.current.v;
    for (const [times, colour] of [[E.A.beats, '#ffffff0c'], [E.A.downbeats, '#ffffff22']] as const) {
      c.x.strokeStyle = colour; c.x.lineWidth = 1;
      let last = -Infinity;
      for (const t of times) {
        if (t < start || t > start + span) continue;
        const px = ((t - start) / span) * c.w;
        if (px - last < 4) continue;
        last = px;
        c.x.beginPath(); c.x.moveTo(Math.round(px) + 0.5, 0); c.x.lineTo(Math.round(px) + 0.5, c.h); c.x.stroke();
      }
    }
    drawLane(c.x, c.w, timelineLanes()[0], 0, c.h, start, span);
    // the lyrics: TIMELINE's own lane (its phrase cards and, zoomed in, its words)
    const l = cv(lyr.current);
    if (l) drawLyricsLane(l.x, l.w, 0, l.h, timelineLanes().find((x) => x.name === 'LYRICS')?.color ?? '#f0c46b', start, span);
  }, [songId]);
  // the playhead in the view: every frame the loop draws (playing, a seek), and after every view change - the loop does
  // not draw while the song is paused, and a pan or a zoom must not leave the line where the old view had it
  const placeHead = useCallback(() => {
    if (!head.current) return;
    const cur = live.current.v;
    const t = active() ? now() : -1;
    const shown = t >= cur.start && t <= cur.start + cur.span;
    head.current.style.display = shown ? 'block' : 'none';
    if (shown) head.current.style.left = `${((t - cur.start) / cur.span) * 100}%`;
  }, [songId]);
  useLayoutEffect(() => { paint(); placeHead(); }, [paint, placeHead, stored, len, scheme, sectionsRev]);
  useEffect(() => {
    const ro = new ResizeObserver(() => paint());
    if (wave.current) ro.observe(wave.current);
    if (lyr.current) ro.observe(lyr.current);
    registerFrameHook('shotz-view', () => {
      const { v: cur, follow: f } = live.current;
      const t = active() ? now() : -1;
      if (f && t >= 0 && useTransport.getState().playing) {
        const n = clampView(live.current.len, t - cur.span / 2, cur.span);
        if (Math.abs(n.start - cur.start) > 0.01) setView(n.start, n.span);
      }
      placeHead();
    });
    return () => { ro.disconnect(); registerFrameHook('shotz-view', null); };
  }, [paint, placeHead, setView, songId]);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      const sideways = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey && !sideways) return;
      e.preventDefault();
      const cur = live.current.v, r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoomAt(cur.span * Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.003))), Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
      else { stopFollow(); setView(cur.start + ((sideways ? e.deltaX : e.deltaY) / Math.max(1, r.width)) * cur.span, cur.span); }
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [zoomAt, stopFollow, setView]);

  /** Drag a lane's bottom edge (TIMELINE's gesture): its height follows; it is remembered when the drag ends. */
  const resizeLane = (e: ReactPointerEvent<HTMLDivElement>, key: LaneKey) => {
    if (e.button !== 0) return;
    e.preventDefault(); e.stopPropagation();
    const y0 = e.clientY, h0 = laneH(key), scale = uiZoom(), id = e.pointerId, el = e.currentTarget;
    let h = h0;
    try { el.setPointerCapture(id); } catch { /* detached */ }
    const move = (ev: PointerEvent) => { if (ev.pointerId !== id) return; h = Math.max(SHOTZ_LANE_MIN, Math.min(SHOTZ_LANE_MAX, Math.round(h0 + (ev.clientY - y0) / scale))); setResizing({ key, h }); };
    const end = (ev: PointerEvent) => {
      if (ev.pointerId !== id) return;
      window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end);
      if (ev.type === 'pointerup') setShotzHeight(key, h);
      setResizing(null);
    };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  };
  const resizeKey = (e: React.KeyboardEvent, key: LaneKey) => {
    if (!['ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) return;
    e.preventDefault(); e.stopPropagation();
    setShotzHeight(key, e.key === 'Home' ? null : laneH(key) + (e.key === 'ArrowDown' ? 12 : -12));
  };

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const cur = live.current.v;
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault(); stopFollow();
      const x0 = e.clientX, id = e.pointerId, el = e.currentTarget;
      try { el.setPointerCapture(id); } catch { /* detached */ }
      const move = (ev: PointerEvent) => { if (ev.pointerId === id) setView(cur.start - ((ev.clientX - x0) / r.width) * cur.span, cur.span); };
      const up = (ev: PointerEvent) => { if (ev.pointerId !== id) return; window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); };
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
      return;
    }
    if (e.button !== 0 || !active() || !(len > 0)) return;
    scrubStart(e, (x, rr) => cur.start + (x / rr.width) * cur.span);
  };

  const d = songDataFor(songId);
  const sections = d.sections || d.analysis?.sections || [];
  const runs = runsFor(songId, len);
  const p = proposalOf(songId);
  const { start, span } = v;
  const inView = (a: number, b: number) => b > start && a < start + span;
  const left = (t: number) => `${((Math.max(t, start) - start) / span) * 100}%`;
  const width = (a: number, b: number) => `${((Math.min(b, start + span) - Math.max(a, start)) / span) * 100}%`;
  const camName = (n: number) => { const c = cameras.find((k) => k.number === n); return `CAM ${n}${c?.label ? ` ${c.label}` : ''}`; };
  const step = rulerStep(span);
  const ticks: number[] = [];
  for (let t = Math.ceil(start / step) * step; t <= start + span + 1e-9; t += step) ticks.push(t);
  return (
    <div className="szp-view">
      <div className="szp-toolbar">
        <button className="szp-btn small" onClick={() => setView(0, len)} data-help-title="FIT SONG" data-help="Show the whole song.">FIT SONG</button>
        <button className="szp-btn small" onClick={() => setView(now() - 8, 16)} data-help-title="DETAIL" data-help="Sixteen seconds around the playhead.">DETAIL</button>
        <button className={`szp-btn small${follow ? ' on' : ''}`} onClick={() => { live.current.follow = !follow; setFollow(!follow); if (!follow) setView(now() - v.span / 2, v.span); }} data-help-title="FOLLOW" data-help="Keep the playhead in the middle while the song plays; panning stops it.">FOLLOW</button>
        <label className="szp-zoom">ZOOM <input aria-label="SHOTZ timeline zoom" type="range" min={1} max={Math.max(1, len / Math.min(4, len || 4))} step={0.01} value={len > 0 ? len / span : 1} onChange={(e) => zoomAt(len / Number(e.target.value), 0.5)} /></label>
        <span className="szp-window">{viewTimeLabel(start)} — {viewTimeLabel(start + span)}</span>
        <span className="szp-hint" title="Ctrl + wheel: zoom · Shift + wheel or Alt + drag: pan · click / drag: scrub">Ctrl + wheel: zoom · Shift + wheel or Alt + drag: pan · click / drag: scrub</span>
      </div>
      <div className="szp-timeline">
        <div className="szp-labels">
          <span className="szp-l-ruler">TIME</span>
          {LANES.map((lane) => (
            <div key={lane.key} className="szp-lab" style={{ height: laneH(lane.key) }} data-help-title={lane.key} data-help={`${lane.help} Drag its bottom edge to resize it.`}>
              <span>{lane.key}</span>
              <div className="szp-resize" role="separator" aria-orientation="horizontal" aria-label={`Resize ${lane.key}`} aria-valuenow={laneH(lane.key)} aria-valuemin={SHOTZ_LANE_MIN} aria-valuemax={SHOTZ_LANE_MAX} tabIndex={0}
                data-help-title="Resize" data-help={`Drag to resize the ${lane.key} lane. Double-click or press Home for its default height; Arrow Up / Down shrink or grow it in 12 px steps. The height is remembered.`}
                onPointerDown={(e) => resizeLane(e, lane.key)} onDoubleClick={(e) => { e.stopPropagation(); setShotzHeight(lane.key, null); }} onKeyDown={(e) => resizeKey(e, lane.key)} />
            </div>
          ))}
        </div>
        <div className="szp-rows" ref={stage} onPointerDown={down} data-help-title="The song" data-help="The song over time: the waveform with the grid's bars, its sections and lyric lines in StruKture, the cut list SHOTZ holds now (each camera from its cut to the next), the PROPOSED cuts as ghosts, and the moments the model HEARD. Ctrl + wheel zooms, Shift + wheel or Alt + drag pans, a click or drag scrubs the playhead — SHOTZ follows StruKture's playhead over the SHOTZ BRIDGE.">
          <div className="szp-row szp-ruler">{ticks.map((t) => <span key={t} className="szp-tick" style={{ left: left(t) }}>{timeLabel(t)}</span>)}</div>
          <div className="szp-row szp-wave" style={{ height: laneH('WAVEFORM') }}><canvas ref={wave} /></div>
          <div className="szp-row" style={{ height: laneH('SECTIONS') }}>{sections.filter((x) => inView(x.start, x.end ?? len)).map((x, i) => <div key={i} className="szp-sec" style={{ left: left(x.start), width: width(x.start, x.end ?? len), background: x.color ?? '#3a3f4d' }} title={`${x.name ?? ''} · ${clock(x.start)}`}>{x.name}</div>)}</div>
          <div className="szp-row szp-wave" style={{ height: laneH('LYRICS') }}><canvas ref={lyr} /></div>
          <div className="szp-row szp-cams" style={{ height: laneH('IN SHOTZ') }}>{runs.shotz.filter((r) => inView(r.from, r.to)).map((r) => { const n = Number(/\d+/.exec(r.cut.camera)?.[0] ?? 0); return <div key={r.cut.id} className="szp-run" style={{ left: left(r.from), width: width(r.from, r.to), background: camColour(n) }} title={`${r.cut.number} · ${clock(r.from)} · ${camName(n)}${r.cut.note ? ` · ${r.cut.note}` : ''} — right-click: change the camera`}
            onContextMenu={(e) => openMenu(e, { lane: 'shotz', title: `IN SHOTZ · cut ${r.cut.number} · ${clock(r.from)}`, current: n, pick: (k) => void setShotzCutCamera(songId, r.cut.id, k) })}><b>{n}</b> {camName(n).replace(/^CAM \d+ ?/, '')}</div>; })}</div>
          <div className="szp-row szp-cams" style={{ height: laneH('PROPOSED') }}>{runs.proposed.filter((r) => inView(r.from, r.to)).map((r, i) => <div key={i} className="szp-run szp-ghost" style={{ left: left(r.from), width: width(r.from, r.to), borderColor: camColour(r.cut.camera), color: camColour(r.cut.camera) }} title={`${clock(r.from)} · ${camName(r.cut.camera)}${r.cut.reason ? ` · ${r.cut.reason}` : ''} — right-click: change the camera`}
            onContextMenu={(e) => { const at = p?.cuts.indexOf(r.cut) ?? -1; if (at >= 0) openMenu(e, { lane: 'proposed', title: `PROPOSED · ${clock(r.from)}`, current: r.cut.camera, pick: (k) => editProposedCut(songId, at, { camera: k }) }); }}><b>{r.cut.camera}</b> {r.cut.reason}</div>)}</div>
          <div className="szp-row" style={{ height: laneH('HEARD') }}>{(p?.notes ?? []).filter((n) => inView(n.sec, n.sec + 0.001)).map((n, i) => <div key={i} className="szp-heard" style={{ left: left(n.sec) }} title={`${clock(n.sec)} · ${n.text}`}><span>{n.text}</span></div>)}</div>
          <div className="szp-head" ref={head} />
        </div>
      </div>
      <div className="szp-nav">
        <span>POSITION</span>
        <input aria-label="SHOTZ timeline position" type="range" min={0} max={Math.max(0, len - span)} step={0.01} value={start} disabled={span >= len} onChange={(e) => { stopFollow(); setView(Number(e.target.value), span); }} />
      </div>
      {menu && createPortal(
        <div className="szp-menu" role="menu" aria-label={`${menu.title} — camera`} style={{ left: menu.x, top: menu.y }}>
          <span className="szp-menu-h">{menu.title}</span>
          {cameras.map((k) => {
            const locked = menu.lane === 'shotz' && armed;
            return (
              <button key={k.id} role="menuitemradio" aria-checked={k.number === menu.current} className={k.number === menu.current ? 'on' : ''} disabled={locked}
                onClick={() => { setMenu(null); if (k.number !== menu.current) menu.pick(k.number); }}>
                <i style={{ background: camColour(k.number) }} /><b>CAM {k.number}</b><em>{k.label}</em><small>{k.focalMm ? `${Math.round(k.focalMm)} mm` : k.kind}</small>
              </button>
            );
          })}
          <span className="szp-menu-f">{menu.lane === 'shotz' ? (armed ? 'SHOTZ is ARMED — it takes no edits while live' : 'changes it in SHOTZ now — one undo step there') : 'changes the proposal — SEND TO SHOTZ takes it'}</span>
        </div>, document.body)}
    </div>
  );
}

function ProposalList({ songId, len }: { songId: string; len: number }) {
  const p = useShotzPanel((s) => s.proposals[songId]);
  const cameras = useShotzPanel((s) => s.cameras);
  if (!p || !p.cuts.length) {
    return <div className="szp-empty">No proposed cuts for this song yet. Ask your model (with StruKture's MCP on, and EARSHOT so it can hear): <b>“cut cameras for this song in the SHOTZ panel”</b> — or lay cuts out yourself with + CUT AT PLAYHEAD.</div>;
  }
  return (
    <div className="szp-box">
      <div className="szp-row-h"><span className="szp-h">PROPOSED · {p.cuts.filter((c) => c.on).length} of {p.cuts.length} on</span><span className="szp-dim">by {p.by}{p.summary ? ` — ${p.summary}` : ''}</span></div>
      <div className="szp-list">
        {p.cuts.map((c, i) => {
          const next = p.cuts.slice(i + 1).find((x) => x.on)?.sec ?? len;
          return (
            <div key={`${i}-${c.sec}`} className={`szp-cut${c.on ? '' : ' off'}`}>
              <input type="checkbox" checked={c.on} onChange={(e) => editProposedCut(songId, i, { on: e.target.checked })} data-help-title="ON" data-help="Whether SEND TO SHOTZ takes this cut. Off, it stays in the list (and on the PROPOSED row) but is not sent." />
              <span className="szp-t" onClick={() => { if (activeSong()?.id === songId) seekTo(Math.max(0, c.sec - 2)); }} data-help-title="Time" data-help="The cut's time in song seconds. Click: the playhead goes two seconds before it, to hear the cut land.">{clock(c.sec)}</span>
              <select className="szp-select" value={c.camera} onChange={(e) => editProposedCut(songId, i, { camera: Number(e.target.value) })} style={{ color: camColour(c.camera) }} data-help-title="Camera" data-help="The SHOTZ camera this cut takes to program. Its label and lens come from SHOTZ.">
                {cameras.map((k) => <option key={k.id} value={k.number}>CAM {k.number}{k.label ? ` ${k.label}` : ''}{k.focalMm ? ` · ${Math.round(k.focalMm)} mm` : ''}</option>)}
              </select>
              <select className="szp-select szp-tr" value={c.transition} onChange={(e) => editProposedCut(songId, i, { transition: e.target.value })} data-help-title="Transition" data-help="How the camera comes in: a cut, or a mix / dip / wipe over that many frames.">
                {[...new Set([c.transition, ...TRANSITIONS])].map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <span className="szp-hold">{(next - c.sec).toFixed(1)} s</span>
              <span className="szp-reason" title={c.reason}>{c.reason || '—'}</span>
              <button className="szp-x" onClick={() => removeProposedCut(songId, i)} data-help-title="Remove" data-help="Take this cut out of the proposal.">✕</button>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SendBar({ songId }: { songId: string }) {
  const st = useShotzPanel();
  const [mode, setMode] = useState<SendMode>('add');
  const p = st.proposals[songId];
  const pre = sendPreview(songId, mode);
  const existing = st.song?.songId === songId ? st.song.detail?.cuts.length ?? 0 : 0;
  const copy = () => {
    const text = askPrompt(activeSong());
    void navigator.clipboard?.writeText(text).then(() => log('info', 'shotz', 'SHOTZ panel — ASK CLAUDE: the prompt is on the clipboard; paste it into your model'), () => log('info', 'shotz', `SHOTZ panel — ask your model: ${text}`));
  };
  return (
    <div className="szp-foot">
      <button className="szp-btn" onClick={copy} data-help-title="ASK CLAUDE" data-help="Copies a ready prompt for your model (Claude, Codex…) with StruKture's MCP on: it reads SHOTZ's cameras, hears the song with EARSHOT, and proposes the cuts here. It never sends them to SHOTZ — you do.">ASK CLAUDE</button>
      <button className="szp-btn" disabled={!st.cameras.length || activeSong()?.id !== songId} onClick={() => addProposedCut(songId, now())} data-help-title="+ CUT AT PLAYHEAD" data-help="A cut of your own at the playhead, on the next camera after the one on program there (change it in the list).">+ CUT AT PLAYHEAD</button>
      <button className="szp-btn" disabled={!p} onClick={() => clearProposal(songId)} data-help-title="CLEAR" data-help="Clear the proposal for this song. SHOTZ is not touched.">CLEAR</button>
      <span className="szp-grow" />
      {existing > 0 && (
        <span className="szp-seg" data-help-title="ADD / REPLACE" data-help="ADD: the proposed cuts go in beside SHOTZ's own. REPLACE: SHOTZ's cuts in the stretch the proposal covers (its first cut to its last) are taken out first — fades stay. Each is an undo step in SHOTZ.">
          <button className={`szp-btn small${mode === 'add' ? ' on' : ''}`} onClick={() => setMode('add')}>ADD</button>
          <button className={`szp-btn small${mode === 'replace' ? ' on' : ''}`} onClick={() => setMode('replace')}>REPLACE{mode === 'replace' ? ` ${pre.replaced.length}` : ''}</button>
        </span>
      )}
      <button className="szp-btn pink" disabled={pre.blocked !== null || st.busy !== null} title={pre.blocked ?? undefined} onClick={() => void sendToShotz(songId, mode)}
        data-help-title="SEND TO SHOTZ" data-help="Writes the proposed cuts that are on into this song's cut list in SHOTZ, through its control link — one undo step there (two with REPLACE). SHOTZ's show is then unsaved until you save it in SHOTZ. Refused while SHOTZ is ARMED.">
        {st.busy === 'send' ? 'SENDING…' : `SEND TO SHOTZ · ${pre.on}`}
      </button>
    </div>
  );
}

export function ShotzPanel() {
  const songs = useApp((a) => a.songs);
  const active = useApp((a) => a.activeSong);
  const song = songs[active] ?? null;
  const st = useShotzPanel();
  useEffect(() => { if (song) void refreshShotz({ songId: song.id, quiet: true }); }, [song?.id]);
  // while the panel is open: SHOTZ found again by itself once it starts (every 5 s while it is away), and its cut list
  // kept current while it is there (every 10 s) - quiet, never over a send
  useEffect(() => {
    let tick = 0;
    const id = window.setInterval(() => {
      tick += 1;
      const s = useShotzPanel.getState();
      if (s.busy || !activeSong()) return;
      if (s.status !== 'ok' || tick % 2 === 0) void refreshShotz({ quiet: true });
    }, 5000);
    return () => window.clearInterval(id);
  }, []);
  if (!song) return <div className="szp-body"><div className="szp-empty">No song is open — add one to the set list.</div></div>;
  const len = songDuration(song.id);
  const p = st.proposals[song.id];
  const warnings = p ? proposalWarnings(p.cuts, len) : [];
  const sent = st.lastSend?.songId === song.id ? st.lastSend : null;
  const edit = st.lastEdit?.songId === song.id ? st.lastEdit : null;
  return (
    <div className="szp-body">
      <LinkStrip />
      <SongView songId={song.id} len={len} />
      {warnings.length > 0 && <div className="szp-warn">{warnings.slice(0, 4).join(' · ')}{warnings.length > 4 ? ` · +${warnings.length - 4} more` : ''}</div>}
      <ProposalList songId={song.id} len={len} />
      {edit && (!sent || edit.at > sent.at)
        ? <div className={`szp-report${edit.ok ? '' : ' bad'}`}>{edit.ok ? 'CAMERA · ' : 'NOT CHANGED · '}{edit.message}</div>
        : sent && <div className={`szp-report${sent.ok ? '' : ' bad'}`}>{sent.ok ? 'SENT · ' : 'NOT SENT · '}{sent.message}</div>}
      <SendBar songId={song.id} />
    </div>
  );
}
