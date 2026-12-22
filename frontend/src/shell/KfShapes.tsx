/**
 * SHAPES — the transitions CURVE LAB drops onto a segment, as a row of chips for the KEYFRAMES
 * right-click dialog: a click shapes the segments the dialog points at exactly as dropping that tile
 * on them would (engine/curveDrop.ts planSegmentShape) — each segment keeps its own two values and
 * takes the shape between them, as its interpolation when the shape is one, else as linear keys
 * baked from it. One ⌘Z for all of them.
 */
import { E, type KfPoint, type KfTrack } from '@/engine/state';
import { planSegmentShape, shapeLabel } from '@/engine/curveDrop';
import { curveProgress, nativeMode, type CurvePayload } from '@/engine/curveTypes';
import { applyDropPlan } from '@/engine/curveDropWrite';
import { curvePath } from './CurveDragGhost';
import './curveDrag.css';

const easing = (name: string): CurvePayload => ({ kind: 'easing', name });

/** The palette, in the order it is shown. (Ramp Down is left out: as a transition it is LINEAR.) */
export const SEGMENT_SHAPES: readonly CurvePayload[] = [
  easing('linear'),
  easing('easeInQuad'), easing('easeOutQuad'), easing('easeInOutQuad'),
  easing('easeInCubic'), easing('easeOutCubic'), easing('easeInOutCubic'),
  easing('easeInExpo'), easing('easeOutExpo'), easing('easeInOutExpo'),
  easing('easeInSine'), easing('easeOutSine'), easing('easeInOutSine'),
  { kind: 'recipe', name: 'Section Rise' },
  easing('easeOutBounce'), easing('easeOutElastic'), easing('easeOutBack'),
];

/**
 * The keys of `starts` that start a segment a shape can take (a next key, not on the same beat) — each key's lane and
 * place read in ONE pass over the lanes (the first lane holding it and its first place there, as a find and an indexOf
 * gave): a find, an includes and an indexOf per start was quadratic, and the KEY dialog on a Ctrl-A of a 200k-key lane
 * froze the app for seconds.
 */
function segmentStarts(starts: readonly KfPoint[]): KfPoint[] {
  const want = new Set(starts);
  const next = new Map<KfPoint, KfPoint | null>();                // each start → the key after it in its lane (null: none)
  for (const t of E.kfTracks) {
    const ks = t.keys;
    for (let i = 0; i < ks.length; i++) if (want.has(ks[i]) && !next.has(ks[i])) next.set(ks[i], i + 1 < ks.length ? ks[i + 1] : null);
  }
  return starts.filter((k) => { const n = next.get(k); return !!n && n[0] - k[0] > 1e-6; });
}

export function KfShapes({ starts, tr, onDone }: { starts: KfPoint[]; tr: KfTrack; onDone: () => void }) {
  const segs = segmentStarts(starts);
  const apply = (p: CurvePayload) => {
    const plan = planSegmentShape(E.kfTracks, p, segs, {}, segs.length > 1 ? 'selection' : 'segment');
    if (plan) applyDropPlan(plan, tr.id);
    onDone();
  };
  return (
    <div className="kfm-row kfs-row">
      <div className="kfm-rcap">{segs.length ? `SHAPE · ${segs.length} SEGMENT${segs.length === 1 ? '' : 'S'} · like dropping it from CURVE LAB` : 'SHAPE · no segment here (a lane\'s last key, or a cut)'}</div>
      <div className="kfs-chips">
        {SEGMENT_SHAPES.map((p) => {
          const name = shapeLabel(p);
          const prog = curveProgress(p) ?? ((u: number) => u);
          const exact = !!nativeMode(p);
          return (
            <div key={name} className={`kfs-chip${segs.length ? '' : ' off'}`} data-shape={name}
              title={`${name} — ${exact ? 'set as the segment\'s interpolation (exact)' : 'baked into linear keys that follow it'}; each segment keeps its own two values`}
              onClick={segs.length ? () => apply(p) : undefined}>
              <svg width="20" height="13" viewBox="0 0 34 22"><path d={curvePath(prog, 20)} fill="none" stroke="#8a90a0" strokeWidth="2" /></svg>
              {name.toUpperCase()}
            </div>
          );
        })}
      </div>
    </div>
  );
}
