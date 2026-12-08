/**
 * EXPORT COST [0.25.0]: what a lane will cost LightAct, as a chip on its row (KfCostChip) or on a parameter's header
 * (KfGroupCostChip, its densest component). Only lanes a saved value row binds get one (laneCost is null for the rest):
 *   - EXACT — PREVIEW EXPORT counted the lane as it is now: solid, '60,481', grey / amber / red by costLevel;
 *   - an ESTIMATE from the keys until then: OUTLINED in the level's colour, '≈ 484k', and only from COST_CHIP_MIN
 *     (20,000) up — never solid, never solid red on a guess (a steep straight corner can be counted 3× short);
 *   - a lane bound to a CHOICE row alone, once previewed: '12 switches', grey.
 * The count is one control's: a lane driving several controls of a layer goes out once per control, and the title
 * says so ('422 native keys × 2 controls'). A PREVIEW EXPORT of an ESTIMATE target (the project not read) stays
 * outlined — only the batch's own targets are counted exactly. While a fader or an edit moves, a chip keeps its last
 * answer (laneCost's debounce). A click previews the lane (its whole parameter, on a header). VIEW ▾ EXPORT COST
 * (prefs.kfCostChips) hides them all.
 */
import './kfPreview.css';
import { COST_CHIP_MIN, EXPORT_NATIVE_KEY_LIMIT, LANE_NATIVE_KEY_LIMIT, formatCost } from '@/engine/kfGen/cost';
import { laneCost, previewLanes, useKfPreview, type LaneCost } from '@/engine/kfPreview';
import { useKeyframes } from '@/engine/keyframes';
import { useLightAct } from '@/engine/lightactStore';
import { useMoods } from '@/engine/moods';
import { useSections } from '@/engine/sections';
import { useTempo } from '@/engine/tempo';
import { E } from '@/engine/state';
import { usePrefs } from '@/persist/prefs';

/** The §7.5 title every chip carries. */
export const COST_CHIP_TITLE = `native keys LightAct will get for this lane — ≈ is an estimate from the keys, PREVIEW EXPORT gives the exact count; a lane takes at most ${formatCost(LANE_NATIVE_KEY_LIMIT, true)}, one EXPORT ALL at most ${formatCost(EXPORT_NATIVE_KEY_LIMIT, true)} over the whole show`;

/** Re-render on what a lane's cost reads: its keys, the bindings, the moods, the tempo map, the sections, the preview's results — and the toggle. */
function useCostRevs(): boolean {
  useKeyframes((s) => s.rev);
  useKfPreview((s) => s.rev);
  useLightAct((s) => s.rev);
  useMoods((s) => s.rev);
  useTempo((s) => s.rev);
  useSections((s) => s.rev);
  return usePrefs((s) => s.kfCostChips);
}

function Chip({ c, title, onClick }: { c: LaneCost | null; title: string; onClick: () => void }) {
  if (!c) return null;
  let cls: string, text: string;
  if (c.choiceSwitches !== undefined) { cls = 'switches'; text = `${c.choiceSwitches} switch${c.choiceSwitches === 1 ? '' : 'es'}`; }
  else if (c.exact) { cls = `exact ${c.level}`; text = formatCost(c.native, true); }
  else if (c.native >= COST_CHIP_MIN) { cls = `est ${c.level}`; text = formatCost(c.native, false); }
  else return null;
  // (the lane row below selects on a click and solos on a double-click: the chip's own click is its own)
  return (
    <span className={`kf-cost ${cls}`} title={title}
      onClick={(e) => { e.stopPropagation(); onClick(); }} onDoubleClick={(e) => e.stopPropagation()}>{text}</span>
  );
}

/** ' · 422 native keys × 2 controls' when the count goes out to more than one control of a layer, else nothing. */
function copies(c: LaneCost | null): string {
  return c?.controls && c.controls > 1 ? ` · ${formatCost(c.native, c.exact)} native keys × ${c.controls} controls` : '';
}

/** A lane's chip: nothing for an unbound lane, or while VIEW ▾ EXPORT COST is off. A click previews the lane. */
export function KfCostChip({ trackId }: { trackId: string }) {
  const on = useCostRevs();
  if (!on) return null;
  const c = laneCost(trackId);
  return <Chip c={c} title={`${COST_CHIP_TITLE}${copies(c)} · click: PREVIEW EXPORT`} onClick={() => { void previewLanes([trackId]); }} />;
}

/**
 * A parameter header's chip: its densest component — the most native keys, an exact count or an estimate alike; a
 * parameter whose components are bound only to CHOICE rows shows the one that switches most. A click previews them all.
 */
export function KfGroupCostChip({ trackIds }: { trackIds: readonly string[] }) {
  const on = useCostRevs();
  if (!on) return null;
  let best: { id: string; c: LaneCost } | null = null;
  for (const id of trackIds) {
    const c = laneCost(id);
    if (!c) continue;
    const value = c.choiceSwitches === undefined;
    if (!best) { best = { id, c }; continue; }
    const bestValue = best.c.choiceSwitches === undefined;
    if (value !== bestValue ? value : value ? c.native > best.c.native : (c.choiceSwitches ?? 0) > (best.c.choiceSwitches ?? 0)) best = { id, c };
  }
  if (!best) return null;
  const top = best;
  const name = E.kfTracks.find((t) => t.id === top.id)?.name.trim() || 'a component';
  return <Chip c={top.c} title={`densest component: ${name} — ${COST_CHIP_TITLE}${copies(top.c)} · click: PREVIEW EXPORT of every component`} onClick={() => { void previewLanes(trackIds); }} />;
}
