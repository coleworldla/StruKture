import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMoveDrag } from './moveDrag';
import { applyPreparedMove } from '@/engine/reuseLibraryActions';
import { ReuseCostPreview, useReuseGhost } from '@/panels/ReusePreview';
import { useKeyframes } from '@/engine/keyframes';

export function MoveDragOverlay() {
  const state = useMoveDrag(), [allowed, setAllowed] = useState(false), [error, setError] = useState('');
  const dialog = useRef<HTMLDivElement>(null);
  useReuseGhost(state.pending);
  useEffect(() => {
    setAllowed(false); setError(''); if (!state.pending) return;
    const before = document.activeElement as HTMLElement | null; dialog.current?.focus();
    const off = useKeyframes.subscribe(() => useMoveDrag.setState({ pending: null }));
    return () => { off(); before?.focus(); };
  }, [state.pending]);
  const close = () => useMoveDrag.setState({ pending: null });
  return <>{state.move && createPortal(<div className="reuse-drag-card" style={{ left: state.x + 16, top: state.y + 16 }}><b>{state.move.name}</b><div>{state.label}</div></div>, document.body)}
    {state.pending && createPortal(<div className="reuse-backdrop" onPointerDown={(e) => { if (e.target === e.currentTarget) close(); }}><div className="reuse-dialog" ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Place ${state.pending.plan.move.name}`} onKeyDown={(e) => {
      e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); close(); }
      if (e.key === 'Tab') { const elements = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')]; const first = elements[0], last = elements.at(-1); if (e.shiftKey && (document.activeElement === first || document.activeElement === e.currentTarget)) { e.preventDefault(); last?.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); } }
    }}><h3>{state.pending.plan.move.name}</h3><ReuseCostPreview cost={state.pending.cost} allowed={allowed} onAllow={setAllowed} />
      {state.pending.plan.unplaced.map((l) => <p key={l.id}>Unplaced: {l.name} — {l.reason}</p>)}
      {state.pending.plan.warnings.map((w) => <p key={w}>{w}</p>)}
      {error && <p role="alert">{error}</p>}<div className="reuse-row"><button className="cbtn" onClick={close}>CANCEL</button><button className="cbtn pink" disabled={state.pending.cost.overLimit && !allowed} onClick={() => {
        const r = applyPreparedMove(state.pending!, { allowOverLimit: allowed }); if (r.error) setError(r.error); else close();
      }}>PLACE MOVE</button></div></div></div>, document.body)}</>;
}
