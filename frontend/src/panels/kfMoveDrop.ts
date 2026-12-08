import { useEffect, type RefObject } from 'react';
import { E } from '@/engine/state';
import { kfHit, kfUi, kfX2b, showKfGhost, type KfGhost } from '@/engine/drawKf';
import { prepareMoveForSong } from '@/engine/reuseLibraryActions';
import { registerMoveDropTarget } from '@/shell/moveDrag';
import { useApp } from '@/store/app';
import { kfGridDiv } from '@/engine/kfView';

export function useKfMoveDropTarget(canvasRef: RefObject<HTMLCanvasElement | null>): void {
  useEffect(() => {
    let owned: KfGhost | null = null;
    const leave = () => { if (owned && kfUi.ghost === owned) showKfGhost(null); owned = null; };
    const off = registerMoveDropTarget({ el: () => canvasRef.current, leave, prepare: (move, x, y, alt, trackMap) => {
      const canvas = canvasRef.current; if (!canvas || !E.songId) return { refused: 'Load a song first' };
      const r = canvas.getBoundingClientRect(), px = x - r.left, hit = kfHit(px, y - r.top, canvas);
      if (!hit) { leave(); return { refused: 'Drop on an expanded KEYFRAMES lane' }; }
      const p = prepareMoveForSong(E.songId, move, { kind: 'playhead', beat: kfX2b(px, hit.g), ...(move.clip.lanes.length === 1 ? { targetTrackId: hit.tr.id } : trackMap ? { trackMap: { ...trackMap } } : {}) }, { snap: useApp.getState().kfSnap && !alt, grid: kfGridDiv() });
      if ('refused' in p) { leave(); return p; }
      owned = { label: move.name, spans: p.plan.spans, edits: p.plan.writes.map((w) => ({ trId: w.id, keys: w.keys, spans: w.spans })) }; showKfGhost(owned); return p;
    } });
    return () => { off(); leave(); };
  }, [canvasRef]);
}
