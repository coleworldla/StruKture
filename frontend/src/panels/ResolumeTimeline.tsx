import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { E } from '@/engine/state';
import { now, scrubStart, useTransport } from '@/engine/clock';
import { beatToSeconds, secondsToBeat, snapTempoBeat } from '@/engine/tempoMap';
import { formatSeconds, formatTime, parseTimeEntry, TIME_FORMATS, type TimeFormat } from '@/engine/songTime';
import { tcFps } from '@/time/smpte';
import { addClipOnNewLayer, addClipPlacement, addEffectWindow, addRow, deleteRow, duplicateClipPlacement, moveRow, resolumeDeckConflict, duplicateEffectWindow, getTimeline, moveClipPlacement, moveEffectWindow, removeClipPlacement, removeEffectWindow, resizeClipPlacement, resizeEffectWindow, setResolumeLive, setResolumeTimelineSelection, updateClipPlacement, updateEffectWindow, useResolumeTimeline } from '@/engine/resolumeTimeline';
import { RESOLUME_SOURCE_MIME, ResolumeClipThumbnail, resolumeSourceName, type ResolumeDragSource } from './ResolumeBrowser';
import './resolumeTimeline.css';

type Placement = ReturnType<typeof getTimeline>['placements'][number];
type EffectWindow = ReturnType<typeof getTimeline>['effectWindows'][number];
type Item = { kind: 'clip'; item: Placement } | { kind: 'effect'; item: EffectWindow };
type SnapMode = 'frame' | 'beat' | 'off';
type View = { songId: string | null; start: number; span: number };
type Gesture = { kind: Item['kind']; id: string; songId: string | null; mode: 'move' | 'start' | 'end'; x: number; width: number; span: number; start: number; end: number; pointer: number; rowTop: number };
/** `rowId` / `dy`: the layer under the pointer and how far the block is drawn towards it (it stays in its own row's DOM
 *  until it is dropped — moving it there mid-drag remounted it and lost the pointer capture, so the drop never landed) */
type Draft = { kind: Item['kind']; id: string; start: number; end: number; rowId?: string; dy?: number };
const ROW_MIME = 'application/x-strukture-resolume-row';
/** the NEW LAYER strip below the last layer: a clip dropped there gets a layer of its own */
const NEW_LAYER = '__new-layer';
/** the timeline row under the pointer (a dragged block stays in its own row's DOM until it is dropped) */
function rowAt(x: number, y: number): string | undefined {
  const hit = document.elementsFromPoint(x, y).find((el) => el instanceof HTMLElement && el.classList.contains('rzt-row-track') && !!el.dataset.rowId);
  return (hit as HTMLElement | undefined)?.dataset.rowId;
}

/** Share the composition row when spans do not overlap; retain an interactive block for every window. */
function packEffectWindows(windows: readonly EffectWindow[]) {
  const ends: number[] = [], lanes = new Map<string, number>();
  for (const window of [...windows].sort((a, b) => a.startSec - b.startSec || a.endSec - b.endSec || a.id.localeCompare(b.id))) {
    let lane = ends.findIndex((end) => end <= window.startSec + 1e-9);
    if (lane < 0) lane = ends.length;
    ends[lane] = window.endSec; lanes.set(window.id, lane);
  }
  return { lanes, count: ends.length };
}

function readDrag(raw: string): ResolumeDragSource | null {
  try { const v: unknown = JSON.parse(raw); if (v && typeof v === 'object' && 'kind' in v && 'id' in v && (v.kind === 'clip' || v.kind === 'effect') && typeof v.id === 'string') return { kind: v.kind, id: v.id }; } catch { /* A malformed drag cannot change song state. */ }
  return null;
}

function TimeEntry({ label, value, format, fps, tcOffset, onCommit, onError }: { label: string; value: number; format: TimeFormat; fps: string; tcOffset: string; onCommit: (seconds: number) => void; onError: (reason: string) => void }) {
  const analysisRevision = useApp((s) => s.analysisRev);
  const read = () => E.A ? formatTime(secondsToBeat(E.A, value), format, { A: E.A, fps, tcOffset }) : formatSeconds(value);
  const [text, setText] = useState(read);
  const [invalid, setInvalid] = useState(false);
  const cancelled = useRef(false);
  useEffect(() => { setText(read()); setInvalid(false); }, [value, format, fps, tcOffset, analysisRevision]);
  function commit() {
    if (cancelled.current) { cancelled.current = false; return; }
    if (!E.A) return;
    const parsed = parseTimeEntry(text, format, { A: E.A, fps, tcOffset });
    if (!parsed.ok) { setInvalid(true); onError(parsed.reason); return; }
    const seconds = beatToSeconds(E.A, parsed.kind === 'abs' ? parsed.beat : secondsToBeat(E.A, value) + parsed.delta);
    if (!Number.isFinite(seconds) || seconds < 0) { setInvalid(true); onError('Time must be at or after the song start.'); return; }
    setInvalid(false); onCommit(seconds);
  }
  return <label className="rzt-time-entry">{label}<input aria-label={label} aria-invalid={invalid} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); else if (e.key === 'Escape') { cancelled.current = true; setText(read()); setInvalid(false); e.currentTarget.blur(); } }} /></label>;
}

function SourceInEntry({ value, onCommit }: { value: number; onCommit: (seconds: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return <label className="rzt-time-entry">SOURCE IN s<input aria-label="Clip source in seconds" type="number" min={0} step="0.001" value={text} onChange={(e) => setText(e.target.value)} onBlur={() => { const v = Number(text); if (text.trim() && Number.isFinite(v) && v >= 0) onCommit(v); else setText(String(value)); }} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') e.currentTarget.blur(); }} /></label>;
}

/** Independent arrangement panel. Its parameters are edited only in the existing KEYFRAMES dock. */
export function ResolumeTimelinePanel() {
  const state = useResolumeTimeline();
  const ready = useApp((s) => s.ready);
  const songIndex = useApp((s) => s.activeSong);
  const song = useApp((s) => s.songs[songIndex]);
  useApp((s) => s.analysisRev);
  const duration = useTransport((s) => s.dur);
  const playing = useTransport((s) => s.playing);
  const fps = useSettings((s) => s.set.fps);
  const [timeFormat, setTimeFormat] = useState<TimeFormat>('tc');
  const [snap, setSnap] = useState<SnapMode>('beat');
  const [storedView, setView] = useState<View>({ songId: E.songId, start: 0, span: Infinity });
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [menu, setMenu] = useState<{ item: Item; x: number; y: number } | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const draftRef = useRef<Draft | null>(null);
  const playhead = useRef<HTMLDivElement>(null);
  const playheadHead = useRef<HTMLDivElement>(null);
  const timeline = getTimeline();
  const catalog = state.catalog;
  const total = Math.max(0.001, E.A?.dur ?? duration ?? 60);
  const span = storedView.songId === E.songId ? Math.min(total, Math.max(Math.min(1, total), storedView.span)) : total;
  const start = storedView.songId === E.songId ? Math.min(Math.max(0, storedView.start), Math.max(0, total - span)) : 0;
  const currentClip = timeline.placements.find((p) => p.id === state.selectedPlacementId);
  const currentEffect = timeline.effectWindows.find((p) => p.id === state.selectedWindowId);
  const selected: Item | null = currentClip ? { kind: 'clip', item: currentClip } : currentEffect ? { kind: 'effect', item: currentEffect } : null;
  const activeRow = timeline.rows.find((r) => r.id === state.selectedRowId);
  const effectPacking = packEffectWindows(timeline.effectWindows);
  const deckConflict = resolumeDeckConflict(timeline, catalog);
  const deckMismatch = !!deckConflict;
  const enabled = ready && !!E.songId;
  // playing an arrangement Arena is not following: LIVE OFF sends nothing, so say so where the clips are
  const liveHint = enabled && playing && !state.live && !state.busy && !!state.status?.connected && !deckMismatch
    && (timeline.placements.length > 0 || timeline.effectWindows.length > 0 || timeline.bindings.length > 0);
  /** press-drag on the ruler or the SECTIONS strip moves the tick — playing or not (it resumes at the release) */
  function scrubTick(e: PointerEvent<HTMLDivElement>) {
    if (e.button !== 0) return;
    e.preventDefault();
    const from = start, width = span;
    scrubStart(e, (px, r) => from + Math.max(0, Math.min(1, px / Math.max(1, r.width))) * width);
  }

  useEffect(() => { gesture.current = null; draftRef.current = null; setDraft(null); setMenu(null); setNotice(''); }, [songIndex]);
  useEffect(() => {
    // once a screen frame, moved by transform (no layout), and always — not only while playing: a scrub (here, in
    // KEYFRAMES or TIMELINE) pauses the transport and moves the clock without telling anyone, so a tick drawn only
    // while playing froze for the whole drag and jumped at the release
    let raf = 0, last = '';
    const loop = () => {
      const el = playhead.current;
      if (el) {
        const width = el.parentElement?.clientWidth ?? 0;
        const x = `translateX(${((width * (now() - start)) / span).toFixed(1)}px)`;
        if (x !== last) { last = x; el.style.transform = x; if (playheadHead.current) playheadHead.current.style.transform = x; }
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [start, span]);
  useEffect(() => {
    if (!menu) return;
    const dismiss = (e: globalThis.PointerEvent) => { if (!(e.target as Element).closest('.rzt-context')) setMenu(null); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    document.addEventListener('pointerdown', dismiss); document.addEventListener('keydown', key);
    return () => { document.removeEventListener('pointerdown', dismiss); document.removeEventListener('keydown', key); };
  }, [menu]);

  function snapTime(seconds: number, free = false): number {
    if (free || snap === 'off') return Math.max(0, seconds);
    if (snap === 'beat' && E.A) return Math.max(0, beatToSeconds(E.A, snapTempoBeat(E.A, secondsToBeat(E.A, seconds), 1)));
    const rate = tcFps(fps).fps;
    return Math.max(0, Math.round(seconds * rate) / rate);
  }
  function timeLabel(seconds: number) { return E.A ? formatTime(secondsToBeat(E.A, seconds), timeFormat, { A: E.A, fps, tcOffset: song?.tcOffset }) : formatSeconds(seconds); }
  function zoom(factor: number) {
    const nextSpan = Math.max(Math.min(1, total), Math.min(total, span * factor));
    const anchor = Math.max(start, Math.min(start + span, now()));
    setView({ songId: E.songId, span: nextSpan, start: Math.max(0, Math.min(total - nextSpan, anchor - (anchor - start) / span * nextSpan)) });
  }
  function select(item: Item) {
    setNotice('');
    if (item.kind === 'clip') setResolumeTimelineSelection({ selectedPlacementId: item.item.id, selectedRowId: item.item.rowId, selectedClipId: item.item.clipId, selectedEffectId: null, selectedParameterId: null, selectedWindowId: null });
    else setResolumeTimelineSelection({ selectedWindowId: item.item.id, selectedEffectId: item.item.effectId, selectedPlacementId: null, selectedClipId: null, selectedParameterId: null });
  }
  function selectRow(rowId: string) {
    const row = timeline.rows.find((r) => r.id === rowId);
    setResolumeTimelineSelection({ selectedRowId: rowId, selectedLayerId: row?.layerId ?? null, selectedPlacementId: null, selectedClipId: null, selectedEffectId: null, selectedWindowId: null, selectedParameterId: null });
  }
  function remove(item: Item) { if (item.kind === 'clip') removeClipPlacement(item.item.id); else removeEffectWindow(item.item.id); setMenu(null); }
  function duplicate(item: Item) { if (item.kind === 'clip') duplicateClipPlacement(item.item.id); else duplicateEffectWindow(item.item.id); setMenu(null); }
  function mute(item: Item) { if (item.kind === 'clip') updateClipPlacement(item.item.id, { muted: !item.item.muted }); else updateEffectWindow(item.item.id, { muted: !item.item.muted }); setMenu(null); }
  function resize(item: Item, from: number, to: number) {
    if (to <= from || to > total) { setNotice('A block needs a positive duration inside this song.'); return; }
    if (item.kind === 'clip') resizeClipPlacement(item.item.id, from, to); else resizeEffectWindow(item.item.id, from, to);
  }
  function pointerDown(e: PointerEvent<HTMLDivElement>, item: Item, mode: Gesture['mode']) {
    if (e.button !== 0) return;
    e.stopPropagation(); e.preventDefault(); select(item); setMenu(null);
    const row = e.currentTarget.closest<HTMLElement>('.rzt-row-track');
    if (!row) return;
    const block = e.currentTarget.closest<HTMLDivElement>('.rzt-block')!;
    gesture.current = { kind: item.kind, id: item.item.id, songId: E.songId, mode, x: e.clientX, width: row.getBoundingClientRect().width, span, start: item.item.startSec, end: item.item.endSec, pointer: e.pointerId, rowTop: row.getBoundingClientRect().top };
    // the release ends the gesture wherever it happens, even if the block lost the pointer capture
    const release = (ev: globalThis.PointerEvent) => { if (ev.pointerId !== e.pointerId) return; window.removeEventListener('pointerup', release, true); window.removeEventListener('pointercancel', release, true); pointerEnd(ev, ev.type === 'pointercancel'); };
    window.addEventListener('pointerup', release, true);
    window.addEventListener('pointercancel', release, true);
    try { block.setPointerCapture(e.pointerId); } catch { /* Synthetic pointer events do not capture. */ }
  }
  function pointerMove(e: PointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId || g.songId !== E.songId || !g.width) return;
    const delta = (e.clientX - g.x) / g.width * g.span;
    const minimum = 1 / tcFps(fps).fps;
    let from = g.start, to = g.end;
    let rowId: string | undefined, dy: number | undefined;
    if (g.mode === 'move') {
      from = Math.max(0, Math.min(total - (g.end - g.start), snapTime(g.start + delta, e.altKey))); to = from + g.end - g.start;
      if (g.kind === 'clip') {
        rowId = rowAt(e.clientX, e.clientY);
        const track = rowId ? document.querySelector<HTMLElement>(`.rzt-row-track[data-row-id="${rowId}"]`) : null;
        dy = track ? track.getBoundingClientRect().top - g.rowTop : undefined;
      }
    }
    else if (g.mode === 'start') from = Math.max(0, Math.min(g.end - minimum, snapTime(g.start + delta, e.altKey)));
    else to = Math.min(total, Math.max(g.start + minimum, snapTime(g.end + delta, e.altKey)));
    draftRef.current = { kind: g.kind, id: g.id, start: from, end: to, rowId, dy };
    setDraft(draftRef.current);
  }
  function pointerEnd(e: { pointerId: number }, cancel = false) {
    const g = gesture.current;
    if (!g || g.pointer !== e.pointerId) return;
    gesture.current = null;
    const latest = draftRef.current;
    const fromRow = g.kind === 'clip' ? getTimeline().placements.find((p) => p.id === g.id)?.rowId : undefined;
    const rowChanged = !!latest?.rowId && latest.rowId !== fromRow;
    if (!cancel && g.songId === E.songId && latest && latest.id === g.id && (latest.start !== g.start || latest.end !== g.end || rowChanged)) {
      if (g.mode === 'move') { if (g.kind === 'clip') moveClipPlacement(g.id, latest.start, latest.rowId); else moveEffectWindow(g.id, latest.start); }
      else if (g.kind === 'clip') resizeClipPlacement(g.id, latest.start, latest.end); else resizeEffectWindow(g.id, latest.start, latest.end);
    }
    draftRef.current = null;
    setDraft(null);
  }
  function drop(e: DragEvent<HTMLElement>, rowId?: string) {
    e.preventDefault(); e.stopPropagation();
    const source = readDrag(e.dataTransfer.getData(RESOLUME_SOURCE_MIME));
    if (!source) return;
    if (!enabled) { setNotice('Load an analysed song first — clips are placed in its time.'); return; }
    if (deckMismatch && source.kind === 'clip') { setNotice(deckConflict); return; }
    const bounds = e.currentTarget.getBoundingClientRect();
    const at = Math.min(total - 1 / tcFps(fps).fps, snapTime(start + (e.clientX - bounds.left) / Math.max(1, bounds.width) * span, e.altKey));
    if (source.kind === 'effect') {
      if (rowId) { setNotice('Composition effects belong on COMPOSITION FX — they affect all layers.'); return; }
      const id = addEffectWindow(source.id, at);
      if (id) setResolumeTimelineSelection({ selectedWindowId: id, selectedEffectId: source.id, selectedPlacementId: null, selectedClipId: null, selectedLayerId: null, selectedParameterId: null });
    } else {
      if (!rowId) { setNotice('Drop clips on a layer, or on NEW LAYER below the last one.'); return; }
      const id = rowId === NEW_LAYER ? addClipOnNewLayer(source.id, at) : addClipPlacement(source.id, rowId, at);
      if (!id) setNotice(useResolumeTimeline.getState().error || 'That clip could not be placed here.');
      if (id) setResolumeTimelineSelection({ selectedPlacementId: id, selectedClipId: source.id, selectedEffectId: null, selectedWindowId: null, selectedParameterId: null });
    }
  }
  function block(item: Item) {
    const draftItem = draft?.id === item.item.id && draft.kind === item.kind ? draft : null;
    const from = draftItem?.start ?? item.item.startSec, to = draftItem?.end ?? item.item.endSec;
    if (to <= start || from >= start + span) return null;
    const left = Math.max(0, from - start) / span * 100, right = Math.min(span, to - start) / span * 100;
    const isSelected = selected?.kind === item.kind && selected.item.id === item.item.id;
    const liveClip = item.kind === 'clip' && state.status?.connected ? catalog?.clips.find((c) => c.id === item.item.clipId) : undefined;
    const unresolved = item.kind === 'clip' && !!state.status?.connected && !!catalog && !liveClip;
    const label = liveClip?.name || item.item.name;
    const triggered = item.kind === 'clip' && !!(liveClip ?? catalog?.clips.find((c) => c.id === item.item.clipId))?.trigger;
    const sourceLabel = item.kind === 'clip' ? unresolved ? 'UNRESOLVED · ARENA CLIP MISSING' : `${triggered ? 'TRIGGER · ' : ''}LAYER ${liveClip?.layerIndex ?? item.item.layerIndex} · COLUMN ${liveClip?.columnIndex ?? item.item.columnIndex}` : 'ALL LAYERS · ENABLE WINDOW';
    const sourceNames = item.kind === 'clip' ? [resolumeSourceName(liveClip?.layerName ?? item.item.layerName, 'layer', liveClip?.layerIndex ?? item.item.layerIndex), resolumeSourceName(liveClip?.columnName ?? item.item.columnName, 'column', liveClip?.columnIndex ?? item.item.columnIndex)].filter(Boolean).join(' › ') : '';
    const sourceTitle = unresolved ? 'The saved Arena clip is missing. Reconnect or replace this placement; source indices are never rebound automatically.' : item.kind === 'clip' ? `${sourceLabel}${sourceNames ? ` · ${sourceNames}` : ''}` : 'This window enables the existing composition effect across all layers.';
    const style: CSSProperties = { left: `${left}%`, width: `${right - left}%`, ...(item.kind === 'effect' ? { top: 5 + (effectPacking.lanes.get(item.item.id) ?? 0) * 44 } : {}),
      ...(draftItem?.dy ? { transform: `translateY(${draftItem.dy}px)`, zIndex: 5 } : {}) };
    return <div key={item.item.id} className={`rzt-block ${item.kind}${isSelected ? ' selected' : ''}${item.item.muted ? ' muted' : ''}${unresolved ? ' unresolved' : ''}`} style={style} title={sourceTitle} role="button" tabIndex={0} aria-label={`${label}, ${timeLabel(from)} to ${timeLabel(to)}${unresolved ? ', unresolved source' : ''}`} onClick={(e) => { e.stopPropagation(); select(item); }} onPointerDown={(e) => pointerDown(e, item, 'move')} onPointerMove={pointerMove} onPointerUp={(e) => pointerEnd(e)} onPointerCancel={(e) => pointerEnd(e, true)} onLostPointerCapture={(e) => pointerEnd(e, true)} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); select(item); setMenu({ item, x: Math.min(window.innerWidth - 180, e.clientX), y: Math.min(window.innerHeight - 140, e.clientY) }); }} onKeyDown={(e) => {
      // Space stays the global play / pause even with a block selected
      if (e.key === ' ' && !e.ctrlKey && !e.metaKey) return;
      e.stopPropagation();
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); remove(item); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate(item); }
      else if (e.key.toLowerCase() === 'm') mute(item);
      else if (e.key === 'Enter') { e.preventDefault(); select(item); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const step = snap === 'beat' && E.A ? Math.abs(beatToSeconds(E.A, secondsToBeat(E.A, from) + 1) - from) : 1 / tcFps(fps).fps; const at = Math.max(0, Math.min(total - (to - from), from + (e.key === 'ArrowLeft' ? -step : step))); if (item.kind === 'clip') moveClipPlacement(item.item.id, at); else moveEffectWindow(item.item.id, at); }
    }}>
      <div className="rzt-trim start" aria-label="Trim start" onPointerDown={(e) => pointerDown(e, item, 'start')} />
      {item.kind === 'clip' && <ResolumeClipThumbnail clipId={item.item.clipId} connection={`${state.host}:${state.port}:${state.status?.generation ?? 0}`} className="rzt-source-thumb" />}
      <strong>{unresolved ? '? · ' : item.kind === 'effect' ? 'FX · ' : ''}{label}</strong>
      <span className="rzt-coordinates full">{sourceLabel}{!unresolved && sourceNames ? ` · ${sourceNames}` : ''}</span>
      {item.kind === 'clip' && <span className="rzt-coordinates compact">{unresolved ? 'UNRESOLVED' : `${triggered ? 'TRIG · ' : ''}L${liveClip?.layerIndex ?? item.item.layerIndex} · C${liveClip?.columnIndex ?? item.item.columnIndex}`}</span>}
      <div className="rzt-trim end" aria-label="Trim end" onPointerDown={(e) => pointerDown(e, item, 'end')} />
    </div>;
  }

  return <div className="rzt-panel" onKeyDown={(e) => { if (e.key === 'Escape' && !(e.target instanceof HTMLInputElement)) { gesture.current = null; draftRef.current = null; setDraft(null); setMenu(null); } }}>
    <div className="rzt-toolbar">
      <span className="rzt-deck" title="The active deck is selected in Arena">DECK <strong>{catalog?.deckName || '—'}</strong></span>
      <button className={`rz-btn${snap !== 'off' ? ' on' : ''}`} aria-pressed={snap !== 'off'} onClick={() => setSnap(snap === 'off' ? 'beat' : 'off')}>SNAP</button>
      <select aria-label="Timeline snap grid" value={snap} onChange={(e) => setSnap(e.target.value as SnapMode)}><option value="beat">BEAT</option><option value="frame">FRAME</option><option value="off">FREE</option></select>
      <select aria-label="Timeline time display" value={timeFormat} onChange={(e) => setTimeFormat(e.target.value as TimeFormat)}>{TIME_FORMATS.map((f) => <option key={f.fmt} value={f.fmt}>{f.label}</option>)}</select>
      <button className="rz-btn" aria-label="Zoom timeline out" onClick={() => zoom(1.5)}>−</button><button className="rz-btn" aria-label="Zoom timeline in" onClick={() => zoom(1 / 1.5)}>+</button>
      <button className="rz-btn" onClick={() => setView({ songId: E.songId, start: 0, span: Infinity })}>FIT</button>
      <button className="rz-btn cyan" disabled={!enabled} title="Add a local arrangement row — Arena layers are unchanged" onClick={() => addRow()}>+ LAYER</button>
      <button className="rz-btn" disabled={!enabled || !activeRow} title="Delete the selected local row and its placements; Arena is unchanged" onClick={() => { if (activeRow) deleteRow(activeRow.id); }}>DELETE LAYER</button>
      <span className="rzt-toolbar-spacer" />
      <button className={`rz-btn${state.live ? ' pink' : liveHint ? ' nudge' : ''}`} aria-pressed={state.live} disabled={!enabled || !state.status?.connected || state.busy || deckMismatch} title={state.live ? 'Stop controlling Arena' : 'Arm native Resolume playback and automation'} onClick={() => { void setResolumeLive(!state.live); }}>LIVE {state.live ? 'ON' : 'OFF'}</button>
    </div>
    {(notice || state.error || deckMismatch || liveHint) && <div className={`rz-message${state.error || deckMismatch ? ' error' : ''}`} role="status">{notice || (deckMismatch ? deckConflict : state.error) || 'LIVE is off — Arena is not following the playhead. Switch LIVE ON to launch these clips in Arena.'}</div>}
    {!enabled ? <div className="rz-empty grow"><strong>LOAD A SONG</strong><span>Arrange Arena clips and composition effects against the song clock.</span></div> : <div className="rzt-scroll">
      <div className="rzt-ruler-row"><div className="rzt-gutter ruler">SONG TIME <span>{timeFormat.toUpperCase()}</span></div><div className="rzt-ruler" title="Click or drag to move the playhead" onPointerDown={scrubTick}>{Array.from({ length: 7 }, (_, i) => <span key={i} style={{ left: `${i / 6 * 100}%` }}>{timeLabel(start + span * i / 6)}</span>)}<div className="rzt-playhead-head" ref={playheadHead} /></div></div>
      <div className="rzt-arrangement">
        <div className="rzt-section-row"><div className="rzt-gutter">SECTIONS</div><div className="rzt-section-track" title="Click or drag to move the playhead" onPointerDown={scrubTick}>{E.A?.sections.filter((s) => s.end > start && s.start < start + span).map((s, i) => <span key={i} style={{ left: `${Math.max(0, s.start - start) / span * 100}%`, width: `${(Math.min(start + span, s.end) - Math.max(start, s.start)) / span * 100}%`, color: s.color }}>{s.name}</span>)}</div></div>
        <div className="rzt-row composition" style={{ minHeight: Math.max(49, effectPacking.count * 44 + 5) }}><div className="rzt-gutter"><strong>COMPOSITION FX</strong><span>ALL LAYERS</span></div><div className="rzt-row-track" onDragOver={(e) => { if (e.dataTransfer.types.includes(RESOLUME_SOURCE_MIME)) { e.preventDefault(); e.stopPropagation(); } }} onDrop={(e) => drop(e)}>{timeline.effectWindows.map((w) => block({ kind: 'effect', item: w }))}{!timeline.effectWindows.length && <span className="rzt-drop-hint">Drag an existing composition effect here</span>}</div></div>
        {timeline.rows.map((row, i) => {
          const placed = timeline.placements.filter((p) => p.rowId === row.id);
          const layers = [...new Set(placed.map((p) => p.layerIndex))].sort((a, b) => a - b);
          return <div className={`rzt-row${state.selectedRowId === row.id ? ' selected-row' : ''}${draft?.rowId === row.id ? ' drop-target' : ''}`} key={row.id}>
            <div className="rzt-gutter" draggable title="Drag to reorder the layers" onClick={() => selectRow(row.id)}
              onDragStart={(e) => { e.dataTransfer.setData(ROW_MIME, row.id); e.dataTransfer.effectAllowed = 'move'; }}
              onDragOver={(e) => { if (e.dataTransfer.types.includes(ROW_MIME)) { e.preventDefault(); e.stopPropagation(); } }}
              onDrop={(e) => { const id = e.dataTransfer.getData(ROW_MIME); if (id) { e.preventDefault(); e.stopPropagation(); moveRow(id, i); } }}>
              <strong>{row.name || `LAYER ${i + 1}`}</strong>
              <span>{layers.length ? `PLAYS ON ARENA ${layers.map((l) => `L${l}`).join(' · ')}` : 'ANY CLIP'}</span>
              <span className="rzt-row-order">
                <button className="rz-link" aria-label={`Move ${row.name || `layer ${i + 1}`} up`} disabled={i === 0} onClick={(e) => { e.stopPropagation(); moveRow(row.id, i - 1); }}>▲</button>
                <button className="rz-link" aria-label={`Move ${row.name || `layer ${i + 1}`} down`} disabled={i === timeline.rows.length - 1} onClick={(e) => { e.stopPropagation(); moveRow(row.id, i + 1); }}>▼</button>
              </span>
            </div>
            <div className="rzt-row-track" data-row-id={row.id} onClick={() => selectRow(row.id)} onDragOver={(e) => { if (e.dataTransfer.types.includes(RESOLUME_SOURCE_MIME)) { e.preventDefault(); e.stopPropagation(); } }} onDrop={(e) => drop(e, row.id)}>{placed.map((p) => block({ kind: 'clip', item: p }))}{!placed.length && <span className="rzt-drop-hint">Drag any clip here</span>}</div>
          </div>;
        })}
        <div className="rzt-row new-layer">
          <div className="rzt-gutter"><strong>NEW LAYER</strong><span>drop a clip here</span></div>
          <div className="rzt-row-track" onDragOver={(e) => { if (e.dataTransfer.types.includes(RESOLUME_SOURCE_MIME)) { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; } }} onDrop={(e) => drop(e, NEW_LAYER)}>
            <span className="rzt-drop-hint">{timeline.rows.length ? 'Drag any clip here for a new layer' : 'Drag any clip from RESOLUME BROWSER here — a layer is made for it'}</span>
          </div>
        </div>
        <div className="rzt-playhead-area"><div className="rzt-playhead" ref={playhead} /></div>
      </div>
    </div>}
    {span < total && <label className="rzt-pan">VIEW<input aria-label="Timeline view position" type="range" min={0} max={total - span} step="any" value={start} onChange={(e) => setView({ songId: E.songId, start: Number(e.target.value), span })} /></label>}
    <div className="rzt-selection">
      {!selected ? <span className="rz-muted">Select a block · drag to move · edges to trim · right-click for actions · Alt = free timing</span> : <>
        <strong title={selected.item.name}>{selected.item.name}</strong>
        <TimeEntry key={`${selected.kind}${selected.item.id}start`} label="START" value={selected.item.startSec} format={timeFormat} fps={fps} tcOffset={song?.tcOffset || ''} onCommit={(t) => resize(selected, t, selected.item.endSec)} onError={setNotice} />
        <TimeEntry key={`${selected.kind}${selected.item.id}end`} label="END" value={selected.item.endSec} format={timeFormat} fps={fps} tcOffset={song?.tcOffset || ''} onCommit={(t) => resize(selected, selected.item.startSec, t)} onError={setNotice} />
        {selected.kind === 'clip' && (catalog?.clips.find((c) => c.id === selected.item.clipId)?.trigger
          ? <span className="rz-muted" title="Not on Arena's Timeline transport: StruKture connects the clip when the playhead reaches this block and clears the layer after it; Arena plays it in its own transport (BPM Sync …).">TRIGGERED · plays in Arena’s own transport</span>
          : <><SourceInEntry value={selected.item.sourceInSec} onCommit={(v) => updateClipPlacement(selected.item.id, { sourceInSec: v })} /><button className={`rz-btn${selected.item.loop ? ' on' : ''}`} aria-pressed={selected.item.loop} onClick={() => updateClipPlacement(selected.item.id, { loop: !selected.item.loop })}>LOOP SOURCE</button></>)}
        <button className={`rz-btn${selected.item.muted ? ' on' : ''}`} aria-pressed={!!selected.item.muted} onClick={() => mute(selected)}>MUTE</button>
        <button className="rz-btn" onClick={() => duplicate(selected)}>DUPLICATE</button><button className="rz-btn danger" onClick={() => remove(selected)}>DELETE</button>
      </>}
    </div>
    <div className="rzt-footer"><span>Timeline rows only · {timeline.placements.length} clips · {timeline.effectWindows.length} FX · {timeline.bindings.length} bindings</span><span className={state.live ? 'rz-live' : 'rz-muted'}>{state.live ? 'LIVE — native clock controls Arena · edits go out as you make them' : 'OFFLINE EDITING — LIVE is off'}</span></div>
    {menu && createPortal(<div className="rzt-context" role="menu" style={{ left: Math.max(4, menu.x), top: Math.max(4, menu.y) }}><span>{menu.item.item.name}</span><button role="menuitem" onClick={() => duplicate(menu.item)}>DUPLICATE <small>Ctrl+D</small></button><button role="menuitem" onClick={() => mute(menu.item)}>{menu.item.item.muted ? 'UNMUTE' : 'MUTE'} <small>M</small></button><button role="menuitem" className="danger" onClick={() => remove(menu.item)}>DELETE <small>Del</small></button></div>, document.body)}
  </div>;
}
