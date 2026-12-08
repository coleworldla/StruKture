/**
 * The GENERATOR as a place to drop CURVE LAB shapes: a shape becomes WAVES › CURVE (the shape
 * repeated once per cycle, `setCurveParam`); a behaviour (the ⠿ over CURVE LAB's preview) picks
 * the BEHAVIOR source with that lane, baked as CURVE LAB shapes it — the same bake a drop on a
 * KEYFRAMES lane makes (`pickBehaviorLane`). A lane BEHAVIOR cannot bake (LYRICS) is refused, and
 * the card says so while it is dragged. Nothing is written to a lane — APPLY still does that.
 */
import { useEffect, type RefObject } from 'react';
import { curveName } from '@/engine/curveTypes';
import { isBehaviorLane, pickBehaviorLane, setCurveParam } from '@/engine/generator';
import { log } from '@/log/log';
import { registerCurveDropTarget } from '@/shell/curveDrag';

/** Make the GENERATOR panel's element a drop target for CURVE LAB shapes (the panel calls this with its body). */
export function useGeneratorCurveDropTarget(elRef: RefObject<HTMLElement | null>): void {
  useEffect(() => registerCurveDropTarget({
    id: 'generator',
    el: () => elRef.current,
    hint: (p) => ({
      label: p.kind !== 'behavior' ? `GENERATOR › WAVES › CURVE · ${curveName(p)} once per cycle`
        : isBehaviorLane(p.lane) ? `GENERATOR › BEHAVIOR · bake ${p.lane} as CURVE LAB shapes it`
          : `GENERATOR › BEHAVIOR · ${p.lane} is not a lane BEHAVIOR bakes — nothing to drop here`,
    }),
    drop: (p) => {
      if (p.kind === 'behavior') {
        // (a lane it cannot bake is refused there, with a log line saying why)
        if (!pickBehaviorLane(p.lane)) return false;
        log('info', 'generator', `BEHAVIOR · ${p.lane} as CURVE LAB shapes it — APPLY bakes it into the target lane`);
      } else {
        setCurveParam(p);
        log('info', 'generator', `WAVES › CURVE · ${curveName(p)} — APPLY writes it into the target lane`);
      }
      return true;
    },
    leave: () => {},
  }), [elRef]);
}
