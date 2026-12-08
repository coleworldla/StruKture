/**
 * The card that follows the pointer while a CURVE LAB shape is dragged: the shape, its name, and
 * what dropping it right here would do (the hovered target's hint). Portaled to <body> at client
 * coordinates — the app's UI zoom sits on #root, so inside it the card would drift from the pointer —
 * and it lets the pointer through, so what is under it can still be found. Mounted once (Workspace).
 */
import { createPortal } from 'react-dom';
import { curveFn, curveName, type CurvePayload } from '@/engine/curveTypes';
import { useCurveDrag } from './curveDrag';
import './curveDrag.css';

/** An SVG path of `fn` (0–1 → 0–1) in a 34 × 22 box, like CURVE LAB's tiles (overshoot drawn up to a quarter out). */
export function curvePath(fn: (t: number) => number, steps = 24): string {
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const v = Math.max(-0.25, Math.min(1.25, fn(t)));
    pts.push(`${(2 + t * 30).toFixed(1)},${(20 - v * 18).toFixed(1)}`);
  }
  return 'M' + pts.join(' L');
}

/** A payload's path — a behaviour has no 0–1 shape, it is drawn as a wobble. */
export function payloadPath(p: CurvePayload): string {
  const f = curveFn(p);
  return curvePath(f ?? ((t) => 0.35 + 0.3 * Math.sin(t * Math.PI * 5) * (1 - t * 0.4)), 48);
}

export const DROP_ANYWHERE_HINT = 'drop on a KEYFRAMES lane or the GENERATOR';

export function CurveDragGhost() {
  const payload = useCurveDrag((s) => s.payload);
  const x = useCurveDrag((s) => s.x);
  const y = useCurveDrag((s) => s.y);
  const label = useCurveDrag((s) => s.label);
  if (!payload || typeof document === 'undefined') return null;
  return createPortal(
    <div className={`cd-ghost${label ? '' : ' none'}`} style={{ left: x + 14, top: y + 12 }} role="status">
      <svg width="40" height="26" viewBox="0 0 34 22"><path d={payloadPath(payload)} fill="none" stroke={payload.kind === 'behavior' ? '#ffc94d' : '#ff4d8f'} strokeWidth="1.8" /></svg>
      <div className="cd-ghost-text">
        <div className="cd-ghost-name">{curveName(payload).toUpperCase()}</div>
        <div className="cd-ghost-hint">{label ?? DROP_ANYWHERE_HINT}</div>
      </div>
    </div>,
    document.body,
  );
}
