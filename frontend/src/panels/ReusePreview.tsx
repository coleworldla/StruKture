import type { ReuseExportCost } from '@/engine/reuseCost';
import { useEffect } from 'react';
import { kfUi, showKfGhost, type KfGhost } from '@/engine/drawKf';
import type { CostedMovePlan, CostedSnapshotPlan } from '@/engine/reuseLibraryActions';
import { E, type KfPoint } from '@/engine/state';
import './reuseLibrary.css';

export function ReuseCostPreview({ cost, allowed, onAllow }: { cost: ReuseExportCost; allowed: boolean; onAllow: (value: boolean) => void }) {
  return <section className="reuse-cost" aria-label="Export cost preview"><b>EXPORT COST</b><p>{cost.label}</p>
    <p className="reuse-muted">Estimate — the exact exporter checks the final output.</p>
    <ul>{cost.lanes.map((l) => <li key={`${l.songId}:${l.trackId}`} className={`reuse-${l.level}`}><b>{l.name}</b> · {l.sourceKeys.toLocaleString()} source → {l.totalNativeKeys == null ? 'unknown' : l.totalNativeKeys.toLocaleString()} native keys{l.controls > 1 ? ` across ${l.controls} controls` : ''}{l.notes.length > 0 && <span> · {l.notes.join('; ')}</span>}</li>)}</ul>
    {cost.unknown.map((s) => <p key={s}>{s}</p>)}
    {cost.overLimit && <label className="reuse-warning"><input type="checkbox" checked={allowed} onChange={(e) => onAllow(e.target.checked)} /> I acknowledge this estimate exceeds the export limit</label>}
  </section>;
}
export function useReuseGhost(preview: CostedMovePlan | CostedSnapshotPlan | null): void {
  useEffect(() => {
    if (!preview) return;
    const plan = preview.plan;
    const ghost: KfGhost = 'writes' in plan
      ? { label: plan.move.name, spans: plan.spans, edits: plan.writes.map((w) => ({ trId: w.id, keys: w.keys, spans: w.spans })) }
      : { label: plan.snapshot.name, spans: [{ from: 0, to: E.A?.totalBeats ?? Math.max(1, ...plan.tracks.map((t) => t.keys.at(-1)?.[0] ?? 0)) }], edits: plan.tracks.filter((t) => plan.trackIds.includes(t.id)).map((t) => {
        // Ghost drawing uses the live lane's attributes. Spell the saved default and empty-component
        // constant into preview keys so the comparison depicts the saved curve without mutating lanes.
        const constant = plan.groups.flatMap((g) => g.components).find((c) => c.scalarTrackId === t.id)?.constantValue ?? 0;
        const keys: KfPoint[] = t.keys.length ? t.keys.map((k) => [k[0], k[1], k[2] || (t.smooth === false ? 'linear' : 'smooth')]) : [[0, constant]];
        return { trId: t.id, keys };
      }) };
    showKfGhost(ghost);
    return () => { if (kfUi.ghost === ghost) showKfGhost(null); };
  }, [preview]);
}
