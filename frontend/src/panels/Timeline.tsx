import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { cueHitAt, drawTimeline, laneH, timelineLanes, timelineHeight, timelineLaneMinHeight, TIMELINE_MAX_LANE_H, TIMELINE_CUE_H, TIMELINE_RULER_H, type Lane, type TimelineDrawOptions } from '@/engine/draw';
import { E } from '@/engine/state';
import { duration, now, scrubStart, seekTo, useTransport } from '@/engine/clock';
import { redrawSoon, registerDrawer, registerRef } from '@/engine/tick';
import { useSections } from '@/engine/sections';
import { SectionSnapButton, SectionStrip } from './SectionStrip';
import { useApp } from '@/store/app';
import { openTempoEditor } from '@/engine/tempo';
import { TEMPO_COLOR, TEMPO_STRIP_H, tempoMarkerHitAt } from '@/engine/tempoMarkerDrawing';
import { uiZoom } from '@/shell/uiScale';
import { useCommitFrame } from '@/shell/commitFrame';
import { setTimelineHeight, usePrefs } from '@/persist/prefs';
import { TimelineLyrics } from './TimelineLyrics';

export function TimelineCaption() {
  useSections((s) => s.rev);
  const ready = useApp((s) => s.ready);
  useApp((s) => s.analysisRev);
  return <>{ready && E.A ? `${E.A.sections.length} sections · drag = move · edges = resize · double-click = rename` : ''}</>;
}

export function TimelineExtras() {
  const open = useApp((s) => s.secEditor);
  const setSecEditor = useApp((s) => s.setSecEditor);
  const ready = useApp((s) => s.ready);
  return <>
    <button className="cbtn" style={{ color: TEMPO_COLOR, background: '#102019' }} disabled={!ready} title="Add a BPM marker at the playhead" onClick={() => openTempoEditor(now())}>+ BPM</button>
    <div className={`cbtn${open ? ' pink' : ' cyan'}`} title="edit the song structure: names, colours, boundaries, split / merge" onClick={() => setSecEditor(!open)}>✎ SECTIONS</div>
  </>;
}

/**
 * TIMELINE's playhead, handed to the frame loop by a ref callback made once: an inline `(el) => registerRef(…)` is a new
 * function every render, so React detaches it (null) and attaches the new one — and every registerRef marks every canvas
 * of the app dirty. Each letter typed into a section's rename field re-rendered this panel and so repainted every panel
 * on the next frame (~2 s with a 200k-key KEYFRAMES lane on screen).
 */
const refPlayhead = (el: HTMLElement | null) => registerRef('ph_tl', el);
// Local lane/view controls must not trigger the section editor's full-frame commit hook.
const TimelineSections = memo(SectionStrip);
const TimelineLyricReader = memo(TimelineLyrics);

interface View { song: string | null; start: number; span: number }
const songDuration = () => Math.max(0.001, E.A?.dur ?? (duration() || 60));
function clampView(start: number, span: number): View {
  const total = songDuration();
  const safeSpan = Number.isFinite(span) ? Math.max(Math.min(4, total), Math.min(total, span)) : total;
  return { song: E.songId, start: Math.max(0, Math.min(total - safeSpan, Number.isFinite(start) ? start : 0)), span: safeSpan };
}
function readView(view: View): View {
  return view.song === E.songId ? clampView(view.start, view.span) : clampView(0, songDuration());
}
/** Hover help for a lane's header row: clicking it makes the lane CURVE LAB's source (the store's selLane). */
function laneRowHelp(lane: Lane): string {
  const tail = ' ▾ collapses the lane; drag its bottom edge to resize it.';
  if (lane.kind === 'audio' || lane.kind === 'lyrics') return `Make ${lane.name} the selected lane. It has no analysis curve, so CURVE LAB has nothing to shape for it.${tail}`;
  if (lane.kind === 'events') return `Select ${lane.name} as the CURVE LAB source — its hit shape and behaviour open there, and the event browser steps through its hits.${tail}`;
  return `Select ${lane.name} as the CURVE LAB source — its behaviour and curve shape open there for editing.${tail}`;
}
function timeLabel(t: number): string {
  t = Math.round(t * 10) / 10;
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
}

export function TimelinePanel() {
  const hidden = useApp((s) => s.laneHidden);
  const toggleLane = useApp((s) => s.toggleLane);
  const setSelLane = useApp((s) => s.setSelLane);
  const sectionsRev = useApp((s) => s.analysisRev);
  const savedHeights = usePrefs((s) => s.timelineHeights);
  const [resizing, setResizing] = useState<{ name: string; height: number } | null>(null);
  const heights = resizing ? { ...savedHeights, [resizing.name]: resizing.height } : savedHeights;
  // Infinity keeps FIT SONG fitted when analysis arrives or the song duration is corrected.
  const [storedView, setStoredView] = useState<View>(() => ({ song: E.songId, start: 0, span: Infinity }));
  const view = readView(storedView);
  const total = songDuration();
  const [follow, setFollow] = useState(true);
  const [focus, setFocus] = useState<'all' | 'lyrics'>('all');
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const sectionRow = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const live = useRef({ hidden, heights, focus, follow, view });
  live.current = { hidden, heights, focus, follow, view };
  const painted = useRef<{ view: View; hidden: typeof hidden; heights: typeof heights; focus: typeof focus; revision: number } | null>(null);
  const gestureCleanup = useRef<(() => void) | null>(null);
  const sectionPress = useRef<number | null>(null);
  useCommitFrame([hidden, toggleLane, setSelLane, sectionsRev], [storedView, follow, focus, savedHeights, resizing]);

  const draw = useCallback(() => {
    if (!canvas.current) return;
    const state = live.current;
    const range = readView(state.view);
    E.tlVS = range.start; E.tlVD = range.span;
    const options: TimelineDrawOptions = { viewStart: range.start, viewDuration: range.span, heights: state.heights, focus: state.focus };
    drawTimeline(canvas.current, state.hidden, options);
    // The section strip must account for the body's vertical scrollbar too.
    if (sectionRow.current && body.current) sectionRow.current.style.paddingRight = `${body.current.offsetWidth - body.current.clientWidth}px`;
    painted.current = { view: range, hidden: state.hidden, heights: state.heights, focus: state.focus, revision: useApp.getState().analysisRev };
  }, []);
  const drawChanged = useCallback(() => {
    const previous = painted.current, state = live.current, range = readView(state.view);
    if (!previous || previous.view.song !== range.song || previous.view.start !== range.start || previous.view.span !== range.span
      || previous.hidden !== state.hidden || previous.heights !== state.heights || previous.focus !== state.focus
      || previous.revision !== useApp.getState().analysisRev) draw();
  }, [draw]);
  const setView = useCallback((start: number, span: number) => {
    const next = clampView(start, span);
    live.current.view = next;
    E.tlVS = next.start; E.tlVD = next.span;
    setStoredView(next.span >= songDuration() ? { ...next, span: Infinity } : next);
    // A following frame, a full redraw and the React commit can all see this change.
    // Paint it once before the frame's playhead is placed, then skip the identical commit paint.
    redrawSoon('tlView', drawChanged);
  }, [drawChanged]);
  const stopFollow = useCallback(() => { live.current.follow = false; setFollow(false); }, []);
  const revealLyrics = useCallback(() => {
    const el = body.current;
    if (!el) return;
    const waveform = timelineLanes()[0];
    const lyricTop = TEMPO_STRIP_H + TIMELINE_CUE_H + TIMELINE_RULER_H + laneH(waveform, live.current.hidden, live.current.heights);
    const lyrics = timelineLanes()[1];
    // A docked panel may be short: put the lyric row in view instead of leaving it below the fold.
    el.scrollTop = el.clientHeight < lyricTop + laneH(lyrics, live.current.hidden, live.current.heights) ? lyricTop : 0;
  }, []);
  const focusRange = useCallback((start: number, end: number) => {
    const next = clampView(start, end - start);
    setView((start + end - next.span) / 2, next.span);
    revealLyrics();
  }, [setView, revealLyrics]);
  const zoomAt = useCallback((span: number, fraction: number) => {
    const current = readView(live.current.view);
    const next = clampView(0, span);
    setView(current.start + current.span * fraction - next.span * fraction, next.span);
  }, [setView]);

  useEffect(() => {
    registerDrawer('tl', draw);
    registerDrawer('tlFollow', () => {
      if (!live.current.follow || sectionPress.current !== null || !useTransport.getState().playing) return;
      const current = readView(live.current.view), t = now();
      // Scroll continuously with the tick; the start/end clamp naturally lets it travel at song edges.
      const next = clampView(t - current.span / 2, current.span);
      if (Math.abs(next.start - current.start) > 0.001) setView(next.start, next.span);
    });
    const ro = new ResizeObserver(() => draw());
    if (canvas.current?.parentElement) ro.observe(canvas.current.parentElement);
    if (body.current) ro.observe(body.current);
    const releaseSection = (event: PointerEvent) => { if (sectionPress.current === event.pointerId) sectionPress.current = null; };
    const blur = () => { sectionPress.current = null; };
    window.addEventListener('pointerup', releaseSection, true);
    window.addEventListener('pointercancel', releaseSection, true);
    window.addEventListener('blur', blur);
    return () => {
      registerDrawer('tl', null); registerDrawer('tlFollow', null); ro.disconnect(); gestureCleanup.current?.();
      window.removeEventListener('pointerup', releaseSection, true);
      window.removeEventListener('pointercancel', releaseSection, true);
      window.removeEventListener('blur', blur);
    };
  }, [draw, setView]);

  useLayoutEffect(() => { drawChanged(); }, [drawChanged, hidden, sectionsRev, storedView, heights, focus]);
  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey && !e.shiftKey) return;
      e.preventDefault();
      const current = readView(live.current.view), r = element.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        zoomAt(current.span * Math.exp(Math.max(-1, Math.min(1, e.deltaY * 0.003))), Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)));
      } else {
        stopFollow(); setView(current.start + ((e.deltaX || e.deltaY) / Math.max(1, r.width)) * current.span, current.span);
      }
    };
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [zoomAt, stopFollow, setView]);

  // A captured gesture owns only view state; Escape, blur and pointercancel restore it.
  const drag = (e: ReactPointerEvent<HTMLElement>, move: (event: PointerEvent) => void, end: (cancel: boolean) => void) => {
    e.preventDefault(); e.stopPropagation(); gestureCleanup.current?.();
    const el = e.currentTarget, id = e.pointerId;
    try { el.setPointerCapture(id); } catch { /* detached test surface */ }
    const onMove = (event: PointerEvent) => { if (event.pointerId === id) move(event); };
    const finish = (cancel: boolean) => {
      window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel); window.removeEventListener('keydown', onKey, true); window.removeEventListener('blur', onBlur);
      gestureCleanup.current = null;
      try { el.releasePointerCapture(id); } catch { /* already released */ }
      end(cancel);
    };
    const onUp = (event: PointerEvent) => { if (event.pointerId === id) finish(false); };
    const onCancel = (event: PointerEvent) => { if (event.pointerId === id) finish(true); };
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(true); } };
    const onBlur = () => finish(true);
    gestureCleanup.current = () => finish(true);
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel); window.addEventListener('keydown', onKey, true); window.addEventListener('blur', onBlur);
  };
  const resizeLane = (e: ReactPointerEvent<HTMLDivElement>, lane: Lane) => {
    if (e.button !== 0) return;
    const y = e.clientY, initial = laneH(lane, hidden, heights), scale = uiZoom();
    let height = initial;
    drag(e, (event) => {
      height = Math.max(timelineLaneMinHeight(lane), Math.min(TIMELINE_MAX_LANE_H, Math.round(initial + (event.clientY - y) / scale)));
      setResizing({ name: lane.name, height });
    }, (cancel) => { if (!cancel) setTimelineHeight(lane.name, height); setResizing(null); });
  };

  const tlDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const current = readView(live.current.view);
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      const x = e.clientX; stopFollow();
      drag(e, (event) => setView(current.start - ((event.clientX - x) / r.width) * current.span, current.span),
        (cancel) => { if (cancel) setView(current.start, current.span); });
      return;
    }
    if (e.button !== 0) return;
    const scale = uiZoom();
    const px = (e.clientX - r.left) / scale;
    const py = (e.clientY - r.top) / scale;
    const width = r.width / scale;
    if (E.A) {
      const marker = tempoMarkerHitAt(E.A.tempoMap ?? [{ start: 0, bpm: E.A.bpm }], px, py, width, current.start, current.span);
      if (marker) { e.stopPropagation(); openTempoEditor(marker.start); return; }
    }
    const c = cueHitAt(px, py - TEMPO_STRIP_H, width, current.start, current.span);
    if (c) { e.stopPropagation(); E.cueSel = c.id; useApp.getState().openCueCard(c.id, e.clientX, e.clientY); seekTo(c.t); return; }
    scrubStart(e, (x, rr) => current.start + (x / rr.width) * current.span);
  };

  const tlDbl = (e: React.MouseEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const scale = uiZoom();
    const px = (e.clientX - r.left) / scale;
    const py = (e.clientY - r.top) / scale;
    const width = r.width / scale;
    if (!E.A) return;
    const current = readView(live.current.view);
    const t = current.start + (px / width) * current.span;
    if (py >= 0 && py < TEMPO_STRIP_H) {
      const marker = tempoMarkerHitAt(E.A.tempoMap ?? [{ start: 0, bpm: E.A.bpm }], px, py, width, current.start, current.span);
      openTempoEditor(marker?.start ?? t); return;
    }
    if (py < TEMPO_STRIP_H || py > TEMPO_STRIP_H + 16) return;
    if (cueHitAt(px, py - TEMPO_STRIP_H, width, current.start, current.span)) return;
    useApp.getState().addCueAt(t, e.clientX, e.clientY);
  };

  return (
    <div className="tl-panel">
      <div className="tl-toolbar">
        <button className="tl-viewbtn" onClick={() => setView(0, total)} title="Show the entire song">FIT SONG</button>
        <button className="tl-viewbtn" onClick={() => setView(now() - 8, Math.min(16, total))} title="See 16 seconds around the playhead">DETAIL</button>
        <button className="tl-viewbtn" aria-pressed={follow} onClick={() => { live.current.follow = !follow; setFollow(!follow); if (!follow) setView(now() - view.span / 2, view.span); }} title="Keep the playhead centered during playback — zoom keeps following; pan to hold the view">FOLLOW</button>
        <button className="tl-viewbtn tl-focus" aria-pressed={focus === 'lyrics'} onClick={() => { setFocus(focus === 'lyrics' ? 'all' : 'lyrics'); if (focus === 'all') revealLyrics(); else if (body.current) body.current.scrollTop = 0; }} title="Show only waveform, lyrics and vocal energy">LYRICS FOCUS</button>
        <label className="tl-zoom">ZOOM <input aria-label="Timeline zoom" type="range" min={1} max={Math.max(1, total / Math.min(4, total))} step={0.01} value={total / view.span} onChange={(e) => zoomAt(total / Number(e.target.value), 0.5)} /></label>
        <span className="tl-window">{timeLabel(view.start)} — {timeLabel(view.start + view.span)}</span>
      </div>
      <TimelineLyricReader onFocusRange={focusRange} />
      <div className="tl-secstrip" ref={sectionRow}
        onPointerDownCapture={(e) => { if (e.button === 0 && (e.target as Element).closest('.tl-sec')) sectionPress.current = e.pointerId; }}
        onDoubleClickCapture={(e) => { if ((e.target as Element).closest('.tl-sec')) stopFollow(); }}
        onKeyDownCapture={(e) => { if (e.key === 'F2' && (e.target as Element).closest('.tl-sec')) stopFollow(); }}>
        <div className="tl-sectools"><SectionSnapButton /></div>
        <TimelineSections viewStart={view.start} viewEnd={view.start + view.span} onDragStart={stopFollow} />
      </div>
      <div className="tl-body" ref={body}>
        <div className="tl-lanes">
          <div className="tl-lane" style={{ height: TEMPO_STRIP_H, color: TEMPO_COLOR, background: '#102019' }} title="Click a BPM marker to edit it; double-click the BPM strip to add a marker" data-help-title="BPM MARKERS" data-help="Open BPM / BEAT GRID with a new marker proposed at the playhead. On the green strip itself, click a marker to edit it or double-click to add one at that time." onClick={() => openTempoEditor(now())}>
            <span className="tl-name" style={{ color: TEMPO_COLOR }}>BPM MARKERS</span>
          </div>
          <div className="tl-lane tl-guide" style={{ height: TIMELINE_CUE_H }} title="Double-click the cue strip to add a cue"><span className="tl-name">CUES</span></div>
          <div className="tl-lane tl-guide" style={{ height: TIMELINE_RULER_H }}><span className="tl-name">TIME</span></div>
          {timelineLanes(focus).map((ln) => {
            const off = !!hidden[ln.name];
            return (
              <div key={ln.name} className="tl-lane" style={{ height: laneH(ln, hidden, heights) }} data-help-title={`${ln.name} lane`} data-help={laneRowHelp(ln)} onClick={() => setSelLane(ln.name)}>
                <button className="tl-chev" aria-label={`${off ? 'Expand' : 'Collapse'} ${ln.name} lane`} aria-expanded={!off} title="show / hide lane"
                  data-help={off ? `Expand the ${ln.name} lane back to its full height.` : `Collapse the ${ln.name} lane to a thin strip. Display only — nothing in the song or its routes changes.`}
                  onClick={(e) => { e.stopPropagation(); toggleLane(ln.name); }}>{off ? '▸' : '▾'}</button>
                <div className="tl-dot" style={{ background: ln.color, opacity: off ? 0.4 : 1 }} />
                <div className="tl-name" style={{ color: off ? '#575d6d' : '#c6cbd8' }}>{ln.name}</div>
                {!off && <div className="tl-lane-resize" data-lane={ln.name} role="separator" aria-label={`Resize ${ln.name} lane`} aria-orientation="horizontal" aria-valuenow={laneH(ln, hidden, heights)} aria-valuemin={timelineLaneMinHeight(ln)} aria-valuemax={TIMELINE_MAX_LANE_H} tabIndex={0} title="Drag to resize — double-click to reset" data-help={`Drag to resize the ${ln.name} lane. Double-click or press Home to return it to its default height; Arrow Up / Down shrink or grow it in 12 px steps. The height is remembered.`} onPointerDown={(e) => resizeLane(e, ln)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); setTimelineHeight(ln.name, null); }} onKeyDown={(e) => {
                  if (!['ArrowUp', 'ArrowDown', 'Home'].includes(e.key)) return;
                  e.preventDefault(); e.stopPropagation();
                  setTimelineHeight(ln.name, e.key === 'Home' ? null : Math.max(timelineLaneMinHeight(ln), laneH(ln, hidden, heights) + (e.key === 'ArrowDown' ? 12 : -12)));
                }} />}
              </div>
            );
          })}
        </div>
        <div className="tl-canvas" ref={stage} data-view-start={view.start} data-view-end={view.start + view.span} style={{ height: timelineHeight(hidden, { heights, focus }) }} onPointerDown={tlDown} onDoubleClick={tlDbl}>
          <canvas ref={canvas} style={{ width: '100%', display: 'block' }} />
          <div className="playhead" ref={refPlayhead} />
        </div>
      </div>
      <div className="tl-navigation">
        <span>POSITION</span><input aria-label="Timeline position" type="range" min={0} max={Math.max(0, total - view.span)} step={0.01} value={view.start} disabled={view.span >= total} onChange={(e) => { stopFollow(); setView(Number(e.target.value), view.span); }} />
        <span className="tl-navhint" title="Ctrl + wheel to zoom · Shift + wheel or Alt + drag to pan · drag a lane divider to resize">Ctrl + wheel: zoom · Shift + wheel: pan</span>
      </div>
    </div>
  );
}
