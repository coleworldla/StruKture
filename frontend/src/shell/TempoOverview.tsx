import { createContext, memo, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { Analysis } from '@/engine/analysis';
import { now } from '@/engine/clock';
import { cv, drawWave, songWaveData } from '@/engine/draw';
import { useSections } from '@/engine/sections';
import { bpmAt, secondsToBeat, validateTempoMap, type TempoRange } from '@/engine/tempoMap';
import { fourBeatTempoView, layoutTempoLabels, sameTempoView, tempoDetailGrid } from '@/engine/tempoOverviewGeometry';
import { MIN_TEMPO_VIEW_SECONDS, tempoViewAt, zoomTempoView, type TempoView } from '@/engine/tempoViewport';
import { useSettings } from '@/settings/settings';
import { useSkin } from '@/theme/skin';
import './TempoOverview.css';

const preciseTime = (t: number) => { const ms = Math.round(t * 1000); return `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}`; };
const percent = (time: number, view: TempoView) => (time - view[0]) / (view[1] - view[0]) * 100;
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n));
const timeAt = (clientX: number, rect: DOMRect, window: TempoView) => Math.round(clamp(window[0] + (clientX - rect.left) / rect.width * (window[1] - window[0]), window[0], window[1]) * 1000) / 1000;
const stopPointer = (event: ReactPointerEvent<HTMLButtonElement>) => event.stopPropagation();
type Gesture = { x: number; time: number; view: TempoView; rect: DOMRect; pan: boolean; offset: number };
type PointerHandler = (event: ReactPointerEvent<HTMLDivElement>) => void;

interface WaveViewProps {
  analysis: Analysis; buffer?: AudioBuffer | null; view: TempoView; rows: TempoRange[]; start: number; end: number;
  overview?: boolean; selected?: number; showGrid: boolean; showMarkers: boolean;
  plotRef: RefObject<HTMLDivElement | null>; liveSelection?: TempoView | null;
  onMarker: (time: number) => void; onPointerDown: PointerHandler; onPointerMove: PointerHandler; onPointerUp: PointerHandler; onPointerCancel: PointerHandler;
}

/** The beat detail view, read only by the overview's detail-window box: zoom and pan re-render that box, not the
 * whole overview waveform with its marker lines and labels (the overview's own props do not change with the view). */
const DetailViewContext = createContext<TempoView | null>(null);

const DetailWindow = memo(function DetailWindow({ view }: { view: TempoView }) {
  const detailView = useContext(DetailViewContext);
  return detailView && <div className="tempo-detail-window" aria-label="Beat detail window" style={{ left: `${percent(detailView[0], view)}%`, width: `${(detailView[1] - detailView[0]) / (view[1] - view[0]) * 100}%` }} />;
});

/** Marker lines and labels take primitive props, so an edit to one BPM re-renders only that marker's line and label. */
const MarkerLine = memo(function MarkerLine({ left }: { left: number }) {
  return <div className="tempo-marker-line" style={{ left: `${left}%` }} />;
});

interface MarkerLabelProps { start: number; text: string; visible: boolean; left: number; maxWidth: number; onMarker: (time: number) => void }
const MarkerLabel = memo(function MarkerLabel({ start, text, visible, left, maxWidth, onMarker }: MarkerLabelProps) {
  return <button type="button" className={`tempo-preview-marker${visible ? ' has-label' : ''}`} aria-label={`${text} marker at ${preciseTime(start)}`}
    title={`${text} at ${preciseTime(start)}`} style={visible ? { left: `${left}%`, maxWidth } : { left: `${left}%` }}
    onPointerDown={stopPointer} onPointerUp={stopPointer} onClick={() => onMarker(start)}>{visible ? text : <span aria-hidden="true">▾</span>}</button>;
});

/** The waveform every panel draws (engine/songWaveform.ts) [0.68.0], in its own canvas: drawn again when the view, the song,
 * the scheme, a section or the skin changes, never for an edit to a BPM row. */
const TempoWave = memo(function TempoWave({ dur, wpk, curves, buffer, view }: { dur: number; wpk: Float32Array; curves: Analysis['C']; buffer?: AudioBuffer | null; view: TempoView }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scheme = useSettings((s) => s.set.scheme), sections = useSections((s) => s.rev), skin = useSkin((s) => s.rev);
  useLayoutEffect(() => {
    const draw = () => {
      const g = cv(canvas.current);
      if (g) drawWave(g.x, g.w, g.h / 2, g.h / 2 - 1, view[0], view[1] - view[0], songWaveData({ dur, wpk, C: curves }, buffer));
    };
    draw();
    const node = canvas.current; if (!node) return;
    const observer = new ResizeObserver(draw);
    observer.observe(node); return () => observer.disconnect();
  }, [dur, wpk, curves, buffer, view, scheme, sections, skin]);
  return <canvas ref={canvas} className="tempo-waveform" aria-hidden="true" />;
});

/** Only waveform geometry scales. All labels use normal CSS text at every UI scale. */
const WaveView = memo(function WaveView({ analysis, buffer, view, rows, start, end, overview, selected, showGrid, showMarkers, plotRef, liveSelection, onMarker, ...handlers }: WaveViewProps) {
  const [width, setWidth] = useState(1000);
  const cursor = useRef<HTMLDivElement>(null);
  const markers = useMemo(() => showMarkers ? layoutTempoLabels(rows, view, width, selected) : [], [rows, view, width, selected, showMarkers]);
  const grid = useMemo(() => showGrid && !overview ? tempoDetailGrid(analysis, view, width) : [], [analysis, view, width, showGrid, overview]);
  // Measured before paint, so a real width replaces the 1000 px guess without a second, passive-effect render.
  useLayoutEffect(() => {
    const node = plotRef.current; if (!node) return;
    if (node.clientWidth > 0) setWidth(node.clientWidth);
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next > 0) setWidth((current) => Math.abs(current - next) < 0.5 ? current : next);
    });
    observer.observe(node); return () => observer.disconnect();
  }, [plotRef]);
  useEffect(() => {
    let previous = NaN;
    const update = () => {
      const time = now(); if (time === previous) return; previous = time;
      if (cursor.current) { cursor.current.style.left = `${percent(time, view)}%`; cursor.current.hidden = time < view[0] || time > view[1]; }
    };
    update(); const timer = setInterval(update, 40); return () => clearInterval(timer);
  }, [view]);
  const selection = liveSelection || [start, end];
  const selectionLeft = clamp(percent(selection[0], view), 0, 100), selectionRight = clamp(percent(selection[1], view), 0, 100);
  return <div ref={plotRef} className={`tempo-wave-view ${overview ? 'tempo-wave-view--overview' : 'tempo-wave-view--detail'}`} role="group"
    aria-label={overview ? 'Song overview waveform' : 'Tempo waveform and proposed beat markers'} {...handlers}>
    <div className="tempo-wave-plot">
      {Number.isFinite(selection[0] + selection[1]) && <div className={`tempo-wave-selection${liveSelection ? ' is-dragging' : ''}`} style={{ left: `${selectionLeft}%`, width: `${Math.max(0, selectionRight - selectionLeft)}%` }} />}
      <TempoWave dur={analysis.dur} wpk={analysis.wpk} curves={analysis.C} buffer={buffer} view={view} />
      {grid.map((line) => <div key={line.time} className={`tempo-beat-tick ${line.whole ? 'is-beat' : 'is-subdivision'}${line.downbeat ? ' is-downbeat' : ''}`} style={{ left: `${percent(line.time, view)}%` }}>{line.label && <span>{line.label}</span>}</div>)}
      {markers.map(({ marker }) => <MarkerLine key={marker.start} left={percent(marker.start, view)} />)}
      {[start, end].map((time, i) => Number.isFinite(time) && time >= view[0] && time <= view[1] && <div key={i} className={`tempo-range-line${i ? ' is-out' : ''}`} style={{ left: `${percent(time, view)}%` }}><span>{i ? 'OUT' : 'IN'}</span></div>)}
      {overview && <DetailWindow view={view} />}
      <div ref={cursor} className="tempo-wave-playhead" />
    </div>
    {markers.map(({ marker, visible, left, text, width: labelWidth }) => <MarkerLabel key={marker.start} start={marker.start} text={text} visible={visible} left={visible ? left / width * 100 : percent(marker.start, view)} maxWidth={labelWidth} onMarker={onMarker} />)}
    {!overview && <div className="tempo-detail-ruler" aria-hidden="true">{Array.from({ length: 5 }, (_, index) => <span key={index} style={{ left: `${index * 25}%` }}>{preciseTime(view[0] + (view[1] - view[0]) * index / 4)}</span>)}</div>}
  </div>;
});

export interface TempoOverviewProps {
  analysis: Analysis; buffer?: AudioBuffer | null; start: number; end: number; rows: TempoRange[]; beats: number[];
  onSpan: (start: number, end: number) => void; onSeek: (time: number) => void; onMarker: (time: number) => void; disabled: boolean;
  overviewSlot?: HTMLElement | null; focusRequest?: { time: number; serial: number };
}

/** Song navigation, detail zoom and analysis In/Out remain independent. */
export const TempoOverview = memo(function TempoOverview({ analysis, buffer, start, end, rows, onSpan, onSeek, onMarker, disabled, overviewSlot, focusRequest }: TempoOverviewProps) {
  const timing = useMemo(() => {
    try { return { ...analysis, tempoMap: validateTempoMap(rows, analysis.dur) }; }
    catch { return analysis; }
  }, [analysis, rows]);
  const [view, setView] = useState<TempoView>(() => fourBeatTempoView(timing, focusRequest?.time ?? now(), !!focusRequest));
  const latestView = useRef(view), timingRef = useRef(timing); timingRef.current = timing;
  // Read at event time, so the pointer and marker handlers stay one function each and the memo'd waves skip renders.
  const latest = useRef({ disabled, onSpan, onSeek, onMarker }); latest.current = { disabled, onSpan, onSeek, onMarker };
  const frame = useRef<number | null>(null), selectionFrame = useRef<number | null>(null);
  const wheelRect = useRef<DOMRect | null>(null);
  const detailPlot = useRef<HTMLDivElement>(null), overviewPlot = useRef<HTMLDivElement>(null);
  const detailGesture = useRef<Gesture | null>(null), overviewGesture = useRef<Gesture | null>(null);
  const pendingSelection = useRef<TempoView | null>(null);
  const [liveSelection, setLiveSelection] = useState<TempoView | null>(null);
  const [showGrid, setShowGrid] = useState(true), [showMarkers, setShowMarkers] = useState(true);
  const position = useRef<HTMLSpanElement>(null);
  const bpmReadout = useRef<HTMLOutputElement>(null);
  const wholeView = useMemo<TempoView>(() => [0, analysis.dur], [analysis.dur]);
  const queueView = useCallback((next: TempoView) => {
    if (sameTempoView(latestView.current, next)) return;
    latestView.current = next;
    if (frame.current === null) frame.current = requestAnimationFrame(() => { frame.current = null; wheelRect.current = null; setView(latestView.current); });
  }, []);
  const queueSelection = useCallback((selection: TempoView) => {
    pendingSelection.current = selection;
    if (selectionFrame.current === null) selectionFrame.current = requestAnimationFrame(() => { selectionFrame.current = null; setLiveSelection(pendingSelection.current); });
  }, []);
  const clearSelection = useCallback(() => {
    if (selectionFrame.current !== null) cancelAnimationFrame(selectionFrame.current);
    selectionFrame.current = null; pendingSelection.current = null; setLiveSelection(null);
  }, []);
  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    if (selectionFrame.current !== null) cancelAnimationFrame(selectionFrame.current);
  }, []);
  useEffect(() => {
    if (focusRequest) queueView(fourBeatTempoView(timingRef.current, focusRequest.time, true));
  }, [focusRequest?.time, focusRequest?.serial, queueView]);
  useEffect(() => {
    let previous = NaN;
    const update = () => {
      const time = now(); if (time === previous) return; previous = time;
      if (position.current) position.current.textContent = preciseTime(time);
      const reference = time >= view[0] && time <= view[1] ? time : view[0];
      const text = `${Number(bpmAt(timing, reference).toFixed(2))} BPM`;
      if (bpmReadout.current && bpmReadout.current.textContent !== text) bpmReadout.current.textContent = text;
    };
    update(); const timer = setInterval(update, 40); return () => clearInterval(timer);
  }, [timing, view]);
  useEffect(() => {
    const element = detailPlot.current;
    const wheel = (event: WheelEvent) => {
      event.preventDefault(); event.stopPropagation();
      if (detailGesture.current || (!event.deltaX && !event.deltaY)) return;
      const rect = wheelRect.current ?? element!.getBoundingClientRect(); if (!(rect.width > 0)) return;
      wheelRect.current = rect;
      const current = latestView.current, span = current[1] - current[0];
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const horizontal = event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY);
      const next = horizontal
        ? tempoViewAt(analysis.dur, current[0] + (event.deltaX || event.deltaY) * unit / rect.width * span, span)
        : zoomTempoView(current, analysis.dur, Math.exp(clamp(-event.deltaY * unit * 0.0025, -4, 4)), (event.clientX - rect.left) / rect.width);
      queueView(next); if (frame.current === null) wheelRect.current = null;
    };
    element?.addEventListener('wheel', wheel, { passive: false });
    return () => element?.removeEventListener('wheel', wheel);
  }, [analysis.dur, queueView]);
  const startDetail = useCallback<PointerHandler>((event) => {
    if (event.button !== 0 || (latest.current.disabled && !event.altKey)) return;
    const rect = event.currentTarget.getBoundingClientRect(); if (!(rect.width > 0)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const current = latestView.current;
    detailGesture.current = { x: event.clientX, time: timeAt(event.clientX, rect, current), view: current, rect, pan: event.altKey, offset: 0 };
  }, []);
  const moveDetail = useCallback<PointerHandler>((event) => {
    const gesture = detailGesture.current; if (!gesture) return;
    if (gesture.pan) queueView(tempoViewAt(analysis.dur, gesture.view[0] - (event.clientX - gesture.x) / gesture.rect.width * (gesture.view[1] - gesture.view[0]), gesture.view[1] - gesture.view[0]));
    else { const time = timeAt(event.clientX, gesture.rect, gesture.view); queueSelection([Math.min(gesture.time, time), Math.max(gesture.time, time)]); }
  }, [analysis.dur, queueView, queueSelection]);
  const endDetail = useCallback<PointerHandler>((event) => {
    const gesture = detailGesture.current; detailGesture.current = null; clearSelection();
    if (!gesture || gesture.pan || latest.current.disabled || !(event.currentTarget.getBoundingClientRect().width > 0)) return;
    const time = timeAt(event.clientX, gesture.rect, gesture.view);
    if (Math.abs(event.clientX - gesture.x) > 5 && Math.abs(time - gesture.time) >= 0.01) latest.current.onSpan(Math.min(time, gesture.time), Math.max(time, gesture.time));
    else latest.current.onSeek(time);
  }, [clearSelection]);
  const cancelDetail = useCallback<PointerHandler>(() => { detailGesture.current = null; clearSelection(); }, [clearSelection]);
  const moveOverview = useCallback<PointerHandler>((event) => {
    const gesture = overviewGesture.current; if (!gesture) return;
    const time = timeAt(event.clientX, gesture.rect, wholeView), span = gesture.view[1] - gesture.view[0];
    queueView(tempoViewAt(analysis.dur, time - gesture.offset * span, span));
  }, [analysis.dur, wholeView, queueView]);
  const startOverview = useCallback<PointerHandler>((event) => {
    if (event.button !== 0) return;
    const rect = event.currentTarget.getBoundingClientRect(); if (!(rect.width > 0)) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const current = latestView.current, time = timeAt(event.clientX, rect, wholeView);
    overviewGesture.current = { x: event.clientX, time, view: current, rect, pan: true, offset: time >= current[0] && time <= current[1] ? (time - current[0]) / (current[1] - current[0]) : 0.5 };
    moveOverview(event);
  }, [wholeView, moveOverview]);
  const endOverview = useCallback<PointerHandler>((event) => { moveOverview(event); overviewGesture.current = null; }, [moveOverview]);
  const cancelOverview = useCallback<PointerHandler>(() => { overviewGesture.current = null; }, []);
  const chooseMarker = useCallback((time: number) => { queueView(fourBeatTempoView(timingRef.current, time, true)); latest.current.onMarker(time); }, [queueView]);
  const [lo, hi] = view, span = hi - lo;
  const zoom = (factor: number) => {
    const current = latestView.current, time = now();
    queueView(zoomTempoView(current, analysis.dur, factor, time >= current[0] && time <= current[1] ? (time - current[0]) / (current[1] - current[0]) : 0.5));
  };
  const pan = (fraction: number) => { const current = latestView.current; queueView(tempoViewAt(analysis.dur, current[0] + (current[1] - current[0]) * fraction, current[1] - current[0])); };
  const fitDisabled = disabled || !Number.isFinite(start + end) || end <= start || start < 0 || end > analysis.dur;
  const playhead = now(), bpm = bpmAt(timing, playhead >= lo && playhead <= hi ? playhead : lo);
  const beatCount = secondsToBeat(timing, hi) - secondsToBeat(timing, lo);
  const overview = <DetailViewContext.Provider value={view}><section className="tempo-song-overview" aria-label="Song overview"><div className="tempo-song-overview-heading"><strong>SONG OVERVIEW</strong><span>Drag to move beat detail</span><span>0:00 — {preciseTime(analysis.dur)}</span></div>
    <WaveView analysis={timing} buffer={buffer} view={wholeView} rows={rows} start={start} end={end} overview selected={focusRequest?.time} showGrid={false} showMarkers={showMarkers} plotRef={overviewPlot} onMarker={chooseMarker}
      onPointerDown={startOverview} onPointerMove={moveOverview} onPointerUp={endOverview} onPointerCancel={cancelOverview} />
  </section></DetailViewContext.Provider>;
  return <>
    {overviewSlot ? createPortal(overview, overviewSlot) : overview}
    <section className="tempo-detail" aria-label="Beat detail">
      <div className="tempo-detail-toolbar"><strong>BEAT DETAIL</strong><div className="tempo-detail-zoom">
        <button type="button" aria-label="Zoom out beat grid" disabled={span >= analysis.dur - 1e-9} onClick={() => zoom(0.5)}>−</button>
        <button type="button" aria-label="Zoom in beat grid" disabled={span <= Math.min(MIN_TEMPO_VIEW_SECONDS, analysis.dur) + 1e-9} onClick={() => zoom(2)}>+</button>
        <button type="button" title="Show four beats around the playhead" onClick={() => queueView(fourBeatTempoView(timing, now()))}>4 BEATS</button>
        <button type="button" disabled={fitDisabled} onClick={() => queueView(tempoViewAt(analysis.dur, start, end - start))}>FIT RANGE</button>
        <button type="button" onClick={() => queueView(wholeView)}>WHOLE VIEW</button>
      </div><div className="tempo-detail-visibility"><label><input aria-label="Show beat grid" type="checkbox" checked={showGrid} onChange={(event) => setShowGrid(event.target.checked)} />Grid</label><label><input aria-label="Show BPM markers" type="checkbox" checked={showMarkers} onChange={(event) => setShowMarkers(event.target.checked)} />BPM</label></div>
      <output ref={bpmReadout} className="tempo-detail-bpm" title="BPM at the playhead when visible; otherwise at the start of this view">{Number(bpm.toFixed(2))} BPM</output></div>
      <WaveView analysis={timing} buffer={buffer} view={view} rows={rows} start={start} end={end} selected={focusRequest?.time} showGrid={showGrid} showMarkers={showMarkers} plotRef={detailPlot} liveSelection={liveSelection} onMarker={chooseMarker}
        onPointerDown={startDetail} onPointerMove={moveDetail} onPointerUp={endDetail} onPointerCancel={cancelDetail} />
      <div className="tempo-detail-nav"><button type="button" aria-label="Pan beat grid left" disabled={lo <= 0} onClick={() => pan(-0.5)}>‹</button><input aria-label="Beat grid view position" type="range" min={0} max={Math.max(0, analysis.dur - span)} step="any" value={lo} disabled={span >= analysis.dur} onChange={(event) => queueView(tempoViewAt(analysis.dur, Number(event.target.value), span))} /><button type="button" aria-label="Pan beat grid right" disabled={hi >= analysis.dur - 1e-9} onClick={() => pan(0.5)}>›</button></div>
      <div className="tempo-overview-times"><span>{preciseTime(lo)} — {preciseTime(hi)}</span><output aria-label="Beat grid zoom">×{(analysis.dur / span).toFixed(1)}</output><span>{Number(beatCount.toFixed(2))} beats · {span.toFixed(3)} s</span><span ref={position} aria-label="Playback position" /></div>
      <div className="tempo-detail-help"><span>Wheel to zoom · Shift-wheel / Alt-drag to pan · drag for In/Out · click to seek</span><span className="tempo-wave-resolution">{buffer ? 'Audio detail' : 'Overview peaks · reload audio for detail'}</span></div>
    </section>
  </>;
});
