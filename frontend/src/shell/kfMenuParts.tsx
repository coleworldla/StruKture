/**
 * The KEYFRAMES dialog's building blocks, shared by every body the dialog shows (KfMenus' KEY, SEGMENT, LANE and
 * PARAMETER bodies, and the RANGE, moves, FILTER and PREVIEW EXPORT bodies of 0.25.0): a captioned row of chips, a chip,
 * and an item — the same markup, classes and props they had inside KfMenus.tsx (the kfm-* and menu item styles).
 */
import type { ReactNode } from 'react';
import { E, type KfPoint, type KfTrack } from '@/engine/state';
import { canBend } from '@/engine/kfEdit';
import { pushUndo, undoTop } from '@/engine/notes';

/** A row: its caption at the left, its chips beside it. */
export function Row({ cap, children }: { cap: string; children: ReactNode }) {
  return <div className="kfm-row"><div className="kfm-rcap">{cap}</div><div className="kfm-chips">{children}</div></div>;
}

/**
 * A chip: lit when `on`, greyed and not clickable when `off`, red when `danger`. `help` is the hover card's description
 * when the native `title` is only a terse label ("Linear · 1") — the title stays as it is.
 */
export function Chip({ on, title, help, onClick, children, off, danger }: { on?: boolean; title?: string; help?: string; onClick: () => void; children: ReactNode; off?: boolean; danger?: boolean }) {
  return <div className={`kfm-chip${on ? ' on' : ''}${off ? ' off' : ''}${danger ? ' danger' : ''}`} title={title} data-help={help} onClick={off ? undefined : onClick}>{children}</div>;
}

/** An item: its icon and name, in `fg` (greyed and not clickable when `off`); `help` as on a chip. */
export function Item({ icon, name, onClick, fg, off, title, help }: { icon: string; name: string; onClick: () => void; fg?: string; off?: boolean; title?: string; help?: string }) {
  return (
    <div className={`item${off ? ' off' : ''}`} style={{ color: off ? '#3a3f4d' : fg ?? '#c6cbd8' }} title={title} data-help={help} data-help-title={name} onClick={off ? undefined : onClick}>
      <div className="ico">{icon}</div>{name}
    </div>
  );
}

export function keyLanes(keys: Iterable<KfPoint>): Map<KfPoint, { tr: KfTrack; i: number }> {
  const want = keys instanceof Set ? (keys as Set<KfPoint>) : new Set(keys);
  const out = new Map<KfPoint, { tr: KfTrack; i: number }>();
  if (!want.size) return out;
  for (const tr of E.kfTracks) {
    const ks = tr.keys;
    for (let i = 0; i < ks.length; i++) if (want.has(ks[i]) && !out.has(ks[i])) out.set(ks[i], { tr, i });
  }
  return out;
}

export function bendableOf(segs: readonly KfPoint[], _tr: KfTrack): KfPoint[] {
  const lanes = keyLanes(segs);
  return segs.filter((k) => { const w = lanes.get(k); return !!w && canBend(w.tr, w.i); });
}

export function sliderStep(label: string): object | null {
  const below = undoTop();
  pushUndo({ label });
  const top = undoTop();
  return top !== below ? top : null;
}
