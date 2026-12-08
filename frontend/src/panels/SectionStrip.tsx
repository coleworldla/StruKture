import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { E } from '@/engine/state';
import { seekTo } from '@/engine/clock';
import { bumpSections, moveBoundary, moveSection, renameSection, useSections } from '@/engine/sections';
import type { Analysis, Section } from '@/engine/analysis';
import { beatToSeconds, secondsToBeat, snapTempoBeat } from '@/engine/tempoMap';
import { setSectionSnap, usePrefs } from '@/persist/prefs';
import { fmt } from '@/time/smpte';
import { discardLastUndo, markUnsavedSince, undoTop } from '@/engine/notes';
import { useApp } from '@/store/app';
import { wsSize, wsX, wsY } from '@/shell/wsRef';
import { useCommitFrame } from '@/shell/commitFrame';

export function SectionSnapButton() {
  const snap = usePrefs((s) => s.tlSectionSnap);
  return <button className={`tl-secsnap${snap ? ' on' : ''}`} aria-pressed={snap} title="Snap section moves and edges to beats — hold Alt for free placement" onClick={() => setSectionSnap(!snap)}>SNAP BEAT</button>;
}

type SectionDrag = {
  i: number; boundary: number | null; t0: number; x0: number; width: number; span: number;
  moved: boolean; pushed: boolean; top: object | null; songId: string | null; analysis: Analysis;
  expected: { section: Section; start: number; end: number; original: Pick<Section, 'start' | 'end' | 'e'> }[];
  pointerId: number; target: HTMLDivElement;
};
const sectionTime = (t: number) => fmt(t).slice(0, -1);
const currentDrag = (d: SectionDrag) => E.songId === d.songId && E.A === d.analysis
  && E.A.sections.length === d.expected.length
  && d.expected.every((s, i) => E.A!.sections[i] === s.section && s.section.start === s.start && s.section.end === s.end);
/** Restore just this gesture's shared edges exactly, including short/off-grid loaded sections. */
function restoreDragRange(d: SectionDrag) {
  const first = (d.boundary ?? d.i) - 1, last = d.boundary ?? d.i + 1;
  let changed = false;
  for (let i = first; i <= last; i++) {
    const { section, original } = d.expected[i];
    if (section.start !== original.start || section.end !== original.end || section.e !== original.e) { Object.assign(section, original); changed = true; }
  }
  if (changed) bumpSections();
}

export function SectionStrip({ viewStart = 0, viewEnd, onDragStart }: { viewStart?: number; viewEnd?: number; onDragStart?: () => void }) {
  const sectionsRev = useApp((s) => s.analysisRev);
  const secRev = useSections((s) => s.rev);
  const setSecMenu = useApp((s) => s.setSecMenu);
  const strip = useRef<HTMLDivElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const renameSource = useRef<{ analysis: Analysis; section: Section } | null>(null);
  const [draft, setDraft] = useState('');
  const [feedback, setFeedback] = useState<{ i: number; text: string } | null>(null);
  // Typing and pointer feedback do not invalidate unrelated canvases.
  useCommitFrame([sectionsRev, secRev, setSecMenu, editing], [draft, feedback, viewStart, viewEnd]);
  const drag = useRef<SectionDrag | null>(null);
  const suppressClick = useRef(false);

  const finishDrag = (cancel = false) => {
    const d = drag.current;
    drag.current = null;
    setFeedback(null);
    if (!d) return;
    suppressClick.current = d.moved;
    if (currentDrag(d)) {
      if (cancel && d.pushed) {
        restoreDragRange(d);
      }
      const start = d.analysis.sections[d.boundary ?? d.i].start;
      if (d.pushed && Math.abs(start - d.t0) < 1e-9) {
        restoreDragRange(d);
        if (undoTop() === d.top) discardLastUndo(); else markUnsavedSince(d.top);
      }
    }
    try { d.target.releasePointerCapture(d.pointerId); } catch { /* released by the browser */ }
  };
  // The window receives Escape even after pointerdown prevented focus from leaving another panel.
  const finishRef = useRef(finishDrag);
  finishRef.current = finishDrag;
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && drag.current) { e.preventDefault(); e.stopPropagation(); finishRef.current(true); }
    };
    window.addEventListener('keydown', key, true);
    return () => { window.removeEventListener('keydown', key, true); finishRef.current(); };
  }, []);
  useEffect(() => {
    if (drag.current && !currentDrag(drag.current)) finishRef.current();
    if (renameSource.current && (renameSource.current.analysis !== E.A || E.A?.sections[editing ?? -1] !== renameSource.current.section
      || renameSource.current.section.end <= viewStart || renameSource.current.section.start >= (viewEnd ?? E.A?.dur ?? 0))) {
      renameSource.current = null; setEditing(null);
    }
  }, [sectionsRev, secRev, editing, viewStart, viewEnd]);

  // A section body slides both boundaries; either grip resizes the shared boundary.
  const handleDown = (i: number, boundary: number | null = null) => (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.isPrimary === false || drag.current) return;
    e.stopPropagation();
    suppressClick.current = false;
    const A = E.A;
    const s = A?.sections[i];
    if (!A || !s || editing != null || (boundary === null && (i === 0 || i === A.sections.length - 1))) return;
    e.preventDefault();
    drag.current = {
      i, boundary, t0: A.sections[boundary ?? i].start, x0: e.clientX,
      width: Math.max(1, strip.current?.getBoundingClientRect().width ?? 0),
      span: (viewEnd ?? A.dur) - viewStart,
      moved: false, pushed: false, top: null, songId: E.songId, analysis: A,
      expected: A.sections.map((section) => ({ section, start: section.start, end: section.end, original: { start: section.start, end: section.end, e: section.e } })),
      pointerId: e.pointerId, target: e.currentTarget,
    };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* synthetic event */ }
  };
  const handleMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointerId) return;
    if (!currentDrag(d)) { finishDrag(); return; }
    const A = d.analysis, s = A.sections[d.boundary ?? d.i];
    e.stopPropagation();
    if (!d.moved) {
      if (Math.abs(e.clientX - d.x0) < 3) return;
      d.moved = true;
      // A zoomed section or its grip can leave the visible window. Hold the stable strip
      // before changing its range; clicks still keep their original tab as the target.
      if (strip.current) {
        d.target = strip.current;
        try { d.target.setPointerCapture(d.pointerId); } catch { /* synthetic event */ }
      }
      onDragStart?.();
    }
    let t = d.t0 + ((e.clientX - d.x0) / d.width) * d.span;
    // Returning to the press restores even an off-grid original exactly.
    if (e.clientX !== d.x0 && usePrefs.getState().tlSectionSnap && !e.altKey) t = beatToSeconds(A, snapTempoBeat(A, secondsToBeat(A, t), 1));
    const before = s.start;
    if (e.clientX === d.x0 && d.pushed) restoreDragRange(d);
    else if (d.boundary === null) moveSection(d.i, t, !d.pushed);
    else moveBoundary(d.boundary, t, !d.pushed);
    if (!d.pushed && s.start !== before) { d.pushed = true; d.top = undoTop(); }
    d.expected.forEach((v) => { v.start = v.section.start; v.end = v.section.end; });
    const section = A.sections[d.i];
    setFeedback({ i: d.i, text: `${section.name} · ${sectionTime(section.start)} → ${sectionTime(section.end)} · ${(section.end - section.start).toFixed(2)}s` });
  };
  const handleUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (drag.current?.pointerId === e.pointerId) { e.stopPropagation(); finishDrag(); }
  };
  const beginRename = (i: number) => {
    if (!E.A?.sections[i]) return;
    renameSource.current = { analysis: E.A, section: E.A.sections[i] };
    setEditing(i); setDraft(E.A.sections[i].name);
  };
  const commitRename = () => {
    if (editing != null && renameSource.current?.analysis === E.A && renameSource.current?.section === E.A?.sections[editing]) renameSection(editing, draft);
    renameSource.current = null; setEditing(null);
  };
  const openMenu = (i: number) => (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const ws = wsSize();
    setSecMenu({ i, x: Math.min(ws.w - 170, wsX(e.clientX)), y: Math.min(ws.h - 210, wsY(e.clientY)) });
  };

  const A = E.A;
  const sections = A ? A.sections : [];
  const end = viewEnd ?? A?.dur ?? 0;
  const span = Math.max(0.001, end - viewStart);

  return (
    <div className="tl-secs" ref={strip} onPointerMove={handleMove} onPointerUp={handleUp}
      onPointerCancel={(e) => { if (drag.current?.pointerId === e.pointerId) finishDrag(true); }}
      onLostPointerCapture={(e) => { if (drag.current?.pointerId === e.pointerId && e.target === drag.current.target) finishDrag(); }}>
      {sections.map((s, i) => s.end > viewStart && s.start < end && (
        <div key={i} data-section-index={i} className={`tl-sec${i > 0 && i < sections.length - 1 ? ' movable' : ''}${feedback?.i === i ? ' dragging' : ''}`}
          style={{ left: `${(Math.max(viewStart, s.start) - viewStart) / span * 100}%`, width: `${(Math.min(end, s.end) - Math.max(viewStart, s.start)) / span * 100}%`, background: s.color + '14', borderTopColor: s.color }}
          role="button" tabIndex={0} aria-label={`${s.name}, ${sectionTime(s.start)} to ${sectionTime(s.end)}`}
          title={`${s.name} · ${sectionTime(s.start)} → ${sectionTime(s.end)}\n${i > 0 && i < sections.length - 1 ? 'Drag to move within neighboring sections' : 'Song edge is pinned — drag the inner edge to resize'} · double-click to rename · right-click for more`}
          onPointerDown={handleDown(i)}
          onClick={(e) => { e.stopPropagation(); if (suppressClick.current) { suppressClick.current = false; return; } if (editing !== i) seekTo(s.start); }}
          onDoubleClick={(e) => { e.stopPropagation(); beginRename(i); }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget) return;
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); seekTo(s.start); }
            else if (e.key === 'F2') { e.preventDefault(); e.stopPropagation(); beginRename(i); }
          }}
          onContextMenu={openMenu(i)}>
          {i > 0 && s.start >= viewStart && (
            <div className="tl-sechandle start" data-edge="start" title={`Resize start of ${s.name}`} onPointerDown={handleDown(i, i)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} />
          )}
          {i < sections.length - 1 && s.end <= end && <div className="tl-sechandle end" data-edge="end" title={`Resize end of ${s.name}`} onPointerDown={handleDown(i, i + 1)} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} />}
          {editing === i
            ? <input className="tl-secedit" autoFocus value={draft} spellCheck={false} style={{ color: s.color }} onChange={(e) => setDraft(e.target.value)}
                onBlur={commitRename} onKeyDown={(e) => { if (e.key === 'Enter') commitRename(); else if (e.key === 'Escape') { renameSource.current = null; setEditing(null); } e.stopPropagation(); }}
                onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} />
            : <div className="tl-secname" style={{ color: s.color }}>{s.name}</div>}
        </div>
      ))}
      {feedback && <div className="tl-secfeedback" role="status">{feedback.text}<span>Esc cancels · Alt = free</span></div>}
    </div>
  );
}
