import { useCallback, useRef } from 'react';
import { E, type KfPoint, type KfTrack } from '@/engine/state';
import { bendsAtStart, bendStartsFor, restoreBends, type BendStart } from '@/engine/kfEdit';
import { bendMode, easeMode, easeUnit, slopesOfMode } from '@/engine/parameterEvaluation';
import { kfUi } from '@/engine/drawKf';
import { bumpKeyframes, refreshKeyframes } from '@/engine/keyframes';
import { discardLastUndo, markUnsavedSince, undoTop } from '@/engine/notes';
import { easeLabel } from '@/engine/easeClip';
import { log } from '@/log/log';
import { bendableOf, keyLanes, sliderStep } from './kfMenuParts';
import { SlopeField, type SlopeEntry } from './KfEntryField';
import './kfEasePad.css';

export const R_NAMED = 0.3;
export const R_ARM = 0.2;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const clamp = (n: number) => Math.max(0, Math.min(3, n));
const dots = [{ x: 0, y: 3, name: 'IN' }, { x: 0, y: 0, name: 'SMOOTH' }, { x: 1, y: 1, name: 'LINEAR' }, { x: 3, y: 0, name: 'OUT' }];
const count = (n: number) => `${n} segment${n === 1 ? '' : 's'}`;

/** Pointer magnets only; numeric and keyboard entry keep the requested pair. */
export function padSpell(s0: number, s1: number, free: boolean): { s0: number; s1: number; mode: string } {
  s0 = clamp(s0); s1 = clamp(s1);
  if (!free) {
    for (const d of dots) if (Math.hypot(s0 - d.x, s1 - d.y) <= R_NAMED) return { s0: d.x, s1: d.y, mode: easeMode(d.x, d.y) };
    for (const sign of [-1, 1]) {
      const dx = sign === 1 ? 2 : -1, dy = sign === 1 ? -1 : 2;
      const t = Math.max(0, Math.min(1, ((s0 - 1) * dx + (s1 - 1) * dy) / 5));
      if (Math.hypot(s0 - 1 - t * dx, s1 - 1 - t * dy) <= R_ARM) {
        const mode = bendMode(sign * t), pair = slopesOfMode(mode, false)!;
        return { s0: pair[0], s1: pair[1], mode };
      }
    }
  }
  s0 = r3(s0); s1 = r3(s1);
  return { s0, s1, mode: easeMode(s0, s1) };
}

export interface PadGesture { starts: BendStart[]; home: [number, number] | null; step: object | null; at: number; now?: [number, number]; origin?: [number, number]; cursor?: [number, number]; mode?: string; unlisten?: () => void }

function lay(g: PadGesture, p: ReturnType<typeof padSpell>): boolean {
  const home = !!g.home && Math.abs(p.s0 - g.home[0]) < 1e-9 && Math.abs(p.s1 - g.home[1]) < 1e-9;
  let changed = false;
  for (const s of g.starts) {
    const was = s.key[2];
    if (home || p.mode === (s.mode0 || (s.tr.smooth !== false ? 'smooth' : 'linear'))) restoreBends([s]);
    else s.key[2] = p.mode;
    changed ||= was !== s.key[2];
  }
  g.now = [p.s0, p.s1]; g.mode = p.mode;
  return changed;
}

export function endPadDrag(g: PadGesture): void {
  g.unlisten?.(); g.unlisten = undefined;
  if (kfUi.slider === g) kfUi.slider = null;
  if (bendsAtStart(g.starts)) {
    restoreBends(g.starts);
    if (g.step) { if (undoTop() === g.step) discardLastUndo(); else markUnsavedSince(g.step); }
    refreshKeyframes();
  } else {
    bumpKeyframes();
    log('info', 'keyframes', `${easeLabel(g.mode ?? g.starts[0].key[2] ?? 'linear').toLowerCase()} · ${count(g.starts.length)}`);
  }
}

export function easePairs(segs: readonly KfPoint[], tr: KfTrack) {
  const keys = bendableOf(segs, tr), where = keyLanes(keys);
  const pairs = keys.map(k => slopesOfMode(k[2], where.get(k)!.tr.smooth)!);
  const same = (end: 0 | 1) => pairs.length && pairs.every(p => p[end] === pairs[0][end]) ? pairs[0][end] : null;
  const s0 = same(0), s1 = same(1);
  const shown: [number, number] = pairs.length ? [pairs.reduce((s, p) => s + p[0], 0) / pairs.length, pairs.reduce((s, p) => s + p[1], 0) / pairs.length] : [1, 1];
  return { keys, pairs, s0, s1, shown, home: s0 != null && s1 != null ? [s0, s1] as [number, number] : null };
}

/** Typed slopes keep each segment's other end, including a mixed selection. */
export function EaseFields({ segs, tr }: { segs: readonly KfPoint[]; tr: KfTrack }) {
  const { keys, pairs, s0, s1 } = easePairs(segs, tr);
  const commit = (end: 0 | 1, e: SlopeEntry, text: string) => {
    const modes = pairs.map(p => { const v = clamp(e.op === 'add' ? p[end] + e.x : e.x); return easeMode(end === 0 ? v : p[0], end === 1 ? v : p[1]); });
    if (!keys.some((_, i) => slopesOfMode(modes[i], false)![end] !== pairs[i][end])) return;
    sliderStep(`ease s${end} ${text} · ${count(keys.length)}`);
    keys.forEach((k, i) => { k[2] = modes[i]; });
    bumpKeyframes();
  };
  if (!keys.length) return null;
  return <><SlopeField label="S0" value={s0} onCommit={(e, t) => commit(0, e, t)} /><SlopeField label="S1" value={s1} onCommit={(e, t) => commit(1, e, t)} /></>;
}

export function KfEasePad({ segs, tr, compact }: { segs: readonly KfPoint[]; tr: KfTrack; compact?: boolean }) {
  const { keys, shown, home } = easePairs(segs, tr);
  const gesture = useRef<PadGesture | null>(null), run = useRef<PadGesture | null>(null);
  const ref = useCallback((el: SVGSVGElement | null) => { if (!el && gesture.current) { const g = gesture.current; gesture.current = null; endPadDrag(g); } }, []);
  if (!keys.length) return null;
  const label = `ease · ${count(keys.length)}`;
  const curve = Array.from({ length: 33 }, (_, i) => `${i ? 'L' : 'M'}${i},${22 - easeUnit('ease', 0, i / 32, shown[0], shown[1]) * 22}`).join(' ');
  return <div className={`kf-ease${compact ? ' compact' : ''}`}>
    <svg ref={ref} className="kf-ease-plane" viewBox="-10 -12 116 120" role="group" aria-label="EASE PAD" tabIndex={0}
      onPointerDown={e => {
        if (e.button !== 0) return;
        e.preventDefault(); e.currentTarget.focus();
        if (gesture.current) endPadDrag(gesture.current);
        run.current = null;
        const el = e.currentTarget, rect = el.getBoundingClientRect();
        const g: PadGesture = { starts: bendStartsFor(E.kfTracks, keys), home, now: shown, step: sliderStep(label), at: performance.now() };
        gesture.current = g; kfUi.slider = g;
        const move = (ev: PointerEvent) => {
          const x = ((ev.clientX - rect.left) / rect.width * 116 - 10) / 32;
          const y = (96 - ((ev.clientY - rect.top) / rect.height * 120 - 12)) / 32;
          // Home is a pointer position before magnets or three-decimal spelling. Imported slopes can have any digits,
          // and a mixed selection's mean cannot encode the original shapes at all.
          if (Math.hypot(x - shown[0], y - shown[1]) < 0.75 / 32) {
            const changed = !bendsAtStart(g.starts);
            restoreBends(g.starts); g.now = shown; g.mode = undefined;
            if (changed) refreshKeyframes();
            return;
          }
          if (lay(g, padSpell(x, y, ev.altKey))) refreshKeyframes();
        };
        const end = () => { if (gesture.current !== g) return; gesture.current = null; endPadDrag(g); };
        window.addEventListener('pointermove', move); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end); window.addEventListener('blur', end);
        g.unlisten = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); window.removeEventListener('blur', end); };
        try { el.setPointerCapture(e.pointerId); } catch { /* synthetic */ }
      }}
      onLostPointerCapture={() => { const g = gesture.current; if (g) { gesture.current = null; endPadDrag(g); } }}
      onKeyDown={e => {
        if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return;
        e.preventDefault(); e.stopPropagation();
        if (gesture.current) return;
        const prev = run.current, now = performance.now(), wanted = new Set(keys);
        const same = !!prev && !!prev.step && undoTop() === prev.step && now - prev.at <= 600 && prev.starts.length === keys.length && prev.starts.every(s => wanted.has(s.key));
        const g: PadGesture = same ? prev : { starts: bendStartsFor(E.kfTracks, keys), home, origin: shown, step: sliderStep(label), at: now };
        const pair = same ? g.cursor! : shown, step = e.shiftKey ? 0.25 : 0.05;
        const x = e.key === 'Home' ? 1 : e.key === 'End' ? 0 : pair[0] + (e.key === 'ArrowRight' ? step : e.key === 'ArrowLeft' ? -step : 0);
        const y = e.key === 'Home' ? 1 : e.key === 'End' ? 0 : pair[1] + (e.key === 'ArrowUp' ? step : e.key === 'ArrowDown' ? -step : 0);
        // The keyboard cursor keeps full precision between presses. Rounding the written mode must not accumulate
        // into the next press or prevent an opposite step from restoring the original shape and its spelling.
        g.cursor = [clamp(x), clamp(y)];
        if (g.origin && Math.hypot(g.cursor[0] - g.origin[0], g.cursor[1] - g.origin[1]) < 1e-9) { restoreBends(g.starts); g.now = g.origin; }
        else lay(g, padSpell(g.cursor[0], g.cursor[1], true));
        g.at = now;
        if (bendsAtStart(g.starts)) { restoreBends(g.starts); if (g.step && undoTop() === g.step) discardLastUndo(); run.current = null; refreshKeyframes(); return; }
        run.current = g; bumpKeyframes();
        if (!same) log('info', 'keyframes', `${label} — the pad's arrow keys step s0 (← →) and s1 (↑ ↓) by 0.05, one undo step a run`);
      }}>
      <rect width="96" height="96" className="kf-ease-bg" />
      <path d="M32 0V96M64 0V96M0 32H96M0 64H96" className="kf-ease-grid" />
      <path d="M0 0L32 64L96 96" className="kf-ease-arm" />
      {dots.map(d => <g key={d.name}><circle cx={d.x * 32} cy={96 - d.y * 32} r="2.5" fill="#8a90a0" /><text x={d.x * 32} y={d.name === 'IN' ? -4 : 106} textAnchor={d.x === 0 ? 'start' : d.x === 3 ? 'end' : 'middle'}>{d.name}</text></g>)}
      <circle cx={shown[0] * 32} cy={96 - shown[1] * 32} r="5" fill={home ? tr.color : '#11131b'} stroke={gesture.current ? '#fff' : tr.color} strokeWidth="2" />
    </svg>
    <div className="kf-ease-detail"><div>EASE · {home ? `${shown[0].toFixed(2)} → ${shown[1].toFixed(2)}` : 'MIXED'}</div>
      <svg width="68" height="44" viewBox="0 0 34 22" aria-label="Ease preview"><path d={curve} fill="none" stroke={tr.color} strokeWidth="1" /></svg>
      <div className="kf-ease-help">S0 → · S1 ↑<br />Alt: free · arrows: 0.05</div>
    </div>
  </div>;
}
