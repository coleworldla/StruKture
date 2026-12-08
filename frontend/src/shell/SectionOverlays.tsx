/**
 * SECTIONS editor (floating panel opened from TIMELINE › ✎ SECTIONS) and the
 * right-click section menu. Both edit the active song's structure through
 * engine/sections.ts so every panel follows.
 */
import { useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { E } from '@/engine/state';
import { SECCOLORS } from '@/engine/analysis';
import { addSectionAtPlayhead, clearSections, cycleSectionColor, deleteSection, mergeWithNext, minSectionLen, moveBoundary, parseTime, renameSection, resetSections, setSectionColor, splitSectionAt, useSections } from '@/engine/sections';
import { now, seekTo } from '@/engine/clock';
import { useApp } from '@/store/app';
import { wsSize, wsX, wsY } from '@/shell/wsRef';
import { fmt } from '@/time/smpte';

function TimeField({ value, onCommit, disabled }: { value: number; onCommit: (t: number) => void; disabled?: boolean }) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = draft ?? fmt(value).slice(0, -1);
  const commit = () => { if (draft != null) { const t = parseTime(draft); if (!Number.isNaN(t)) onCommit(t); } setDraft(null); };
  return (
    <input className="sec-time" value={shown} disabled={disabled} spellCheck={false} onChange={(e) => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === 'Enter') commit(); else if (e.key === 'Escape') setDraft(null); e.stopPropagation(); }} onPointerDown={(e) => e.stopPropagation()} />
  );
}

export function SectionEditor() {
  const open = useApp((s) => s.secEditor);
  const pos = useApp((s) => s.secEditorPos);
  const setSecEditor = useApp((s) => s.setSecEditor);
  const setPos = useApp((s) => s.setSecEditorPos);
  useSections((s) => s.rev);
  useApp((s) => s.analysisRev);
  const secIdx = useApp((s) => s.secIdx);
  const drag = useRef<{ dx: number; dy: number } | null>(null);
  const [names, setNames] = useState<Record<number, string>>({});
  if (!open) return null;
  const A = E.A;
  const secs = A ? A.sections : [];
  const min = A ? minSectionLen(A) : 0.5;

  const hdDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.sec-x')) return;
    drag.current = { dx: wsX(e.clientX) - pos.x, dy: wsY(e.clientY) - pos.y };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const hdMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const ws = wsSize();
    setPos(Math.max(0, Math.min(ws.w - 380, wsX(e.clientX) - drag.current.dx)), Math.max(0, Math.min(ws.h - 80, wsY(e.clientY) - drag.current.dy)));
  };
  const hdUp = () => { drag.current = null; };
  const commitName = (i: number) => { const v = names[i]; if (v != null) renameSection(i, v); setNames((m) => { const n = { ...m }; delete n[i]; return n; }); };

  return (
    <div className="sec-editor" style={{ left: pos.x, top: pos.y }} onPointerDown={(e) => e.stopPropagation()}>
      <div className="sec-hd" onPointerDown={hdDown} onPointerMove={hdMove} onPointerUp={hdUp} onPointerCancel={hdUp}>
        <div className="sec-grip">⋮⋮</div>
        <div className="sec-title">SECTIONS</div>
        <div className="sec-cap">{A ? `${secs.length} · min ${min.toFixed(1)}s` : 'load a song'}</div>
        <div style={{ flex: 1 }} />
        <div className="sec-x" onClick={() => setSecEditor(false)}>✕</div>
      </div>
      <div className="sec-rows">
        {secs.map((s, i) => {
          const canSplit = now() - s.start >= min && s.end - now() >= min;
          return (
            <div key={i} className={`sec-row${i === secIdx ? ' on' : ''}`}>
              <div className="sec-num" onClick={() => seekTo(s.start)} title="go to section">{String(i + 1).padStart(2, '0')}</div>
              <div className="sec-sw" style={{ background: s.color }} title="click: next colour" onClick={() => cycleSectionColor(i)} />
              <input className="sec-name" value={names[i] ?? s.name} spellCheck={false} style={{ color: s.color }}
                onChange={(e) => setNames((m) => ({ ...m, [i]: e.target.value }))} onBlur={() => commitName(i)}
                onKeyDown={(e) => { if (e.key === 'Enter') commitName(i); e.stopPropagation(); }} />
              <TimeField value={s.start} disabled={i === 0} onCommit={(t) => moveBoundary(i, t)} />
              <span className="sec-arrow">→</span>
              <TimeField value={s.end} disabled={i === secs.length - 1} onCommit={(t) => moveBoundary(i + 1, t)} />
              <div className={`sec-btn${canSplit ? '' : ' off'}`} title="split at the playhead" onClick={() => { if (canSplit) splitSectionAt(now()); }}>⊢</div>
              <div className={`sec-btn${i < secs.length - 1 ? '' : ' off'}`} title="merge with the next section" onClick={() => mergeWithNext(i)}>⇣</div>
              <div className={`sec-btn del${secs.length > 1 ? '' : ' off'}`} title="remove (range joins the previous section)" onClick={() => deleteSection(i)}>✕</div>
            </div>
          );
        })}
        {!secs.length && <div className="sec-empty">add a song from SET LIST to edit its structure</div>}
      </div>
      <div className="sec-ft">
        <div className="cbtn pink" onClick={() => addSectionAtPlayhead()}>+ SPLIT AT PLAYHEAD</div>
        <div className="cbtn cyan" title="re-derive the structure from the analysis (drops your edits · Ctrl-Z undoes)" onClick={() => resetSections()}>↺ RE-ANALYZE</div>
        <div className="cbtn" title="start over: one section across the whole song (Ctrl-Z undoes)" onClick={() => clearSections()}>✕ CLEAR</div>
        <div style={{ flex: 1 }} />
        <div className="sec-hint">Ctrl-Z undoes · saved with the project</div>
      </div>
    </div>
  );
}

export function SectionMenu() {
  const m = useApp((s) => s.secMenu);
  const setSecMenu = useApp((s) => s.setSecMenu);
  const setSecEditor = useApp((s) => s.setSecEditor);
  useSections((s) => s.rev);
  if (!m) return null;
  const A = E.A;
  const s = A?.sections[m.i];
  if (!A || !s) return null;
  const close = () => setSecMenu(null);
  const min = minSectionLen(A);
  const t = now();
  const canSplit = t > s.start + min && t < s.end - min;
  return (
    <>
      <div className="scrim" onPointerDown={close} onContextMenu={(e) => { e.preventDefault(); close(); }} />
      <div className="sec-menu" style={{ left: m.x, top: m.y }} onPointerDown={(e) => e.stopPropagation()}>
        <div className="sec-mtitle" style={{ color: s.color }}>{s.name}<span>{fmt(s.start).slice(0, -3)} – {fmt(s.end).slice(0, -3)}</span></div>
        <div className="sec-swatches">
          {SECCOLORS.map((c) => <div key={c} className="sec-swatch" style={{ background: c, outline: c === s.color ? '2px solid #e8eaf0' : '2px solid transparent' }} onClick={() => { setSectionColor(m.i, c); }} />)}
        </div>
        <div className="sec-mitem" onClick={() => { const nm = window.prompt('Section name', s.name); if (nm != null) renameSection(m.i, nm); close(); }}>Rename…</div>
        <div className={`sec-mitem${canSplit ? '' : ' off'}`} onClick={() => { if (canSplit) { splitSectionAt(t); close(); } }}>Split at playhead {canSplit ? '' : '(move playhead inside)'}</div>
        <div className={`sec-mitem${m.i < A.sections.length - 1 ? '' : ' off'}`} onClick={() => { if (mergeWithNext(m.i)) close(); }}>Merge with next</div>
        <div className={`sec-mitem del${A.sections.length > 1 ? '' : ' off'}`} onClick={() => { if (deleteSection(m.i)) close(); }}>Remove section</div>
        <div className="sec-mitem" onClick={() => { resetSections(); close(); }}>Re-analyze all sections</div>
        <div className="sec-mitem" onClick={() => { clearSections(); close(); }}>Clear all sections</div>
        <div className="sec-mitem" onClick={() => { setSecEditor(true); close(); }}>Open sections editor…</div>
      </div>
    </>
  );
}
