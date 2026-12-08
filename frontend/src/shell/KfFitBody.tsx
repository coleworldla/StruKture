/**
 * KEYFRAMES › KEY dialog › Filter… [0.25.0] — FIT CURVE, THIN and DECIMATE on the selected keys (engine/kfFit.ts over
 * kfGen/fit.ts). The body the dialog shows for its 'filter' sub (wave 3 adds the item that opens it):
 *  - MODE: FIT CURVE (the stretch drawn again as fewer keys on real eases), THIN (the keys the curve does not need
 *    dropped) or DECIMATE (as few keys as a budget allows — FIT at the smallest tolerance that meets it);
 *  - TOLERANCE (FIT, THIN): 0.001 · 0.002 · 0.005 · 0.01 · 0.02, this device's habit (prefs.kfFitTol through setKfPrefs);
 *  - KEYS (DECIMATE): the budget, at most that many keys on each lane's stretch — half its keys unless typed;
 *  - the readout, '2,048 → 37 keys · max error 0.0042' over every lane (DECIMATE adds the tolerance it reached), the
 *    error MEASURED, never claimed; over a span of 20 beats or more it is stated at the capped samples and says so;
 *  - with LINK on, the note that FIT works per lane;
 *  - APPLY: planned again from the lanes as they are, ONE undo step, the selection moved to the keys written — then the
 *    dialog closes.
 * The plan is made again, debounced (PLAN_DEBOUNCE_MS, one timer at a time — so at most one plan in flight), when an
 * option changes or the keyframes rev moves (an edit, an undo under the open dialog); the first one at once. It is
 * drawn as a ghost on the HOVER layer only (showKfGhost: that layer alone repaints, never the lanes, no unsaved mark) —
 * each lane as it would be, inside each lane's stretch — and the ghost goes when the body does.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Chip, Item, Row } from './kfMenuParts';
import { applyFilter, filterLabel, filterLanes, filterNumber, maxErrorText, planFilter, type FilterMode, type FilterPlan } from '@/engine/kfFit';
import { showKfGhost, type KfGhost } from '@/engine/drawKf';
import { useKeyframes } from '@/engine/keyframes';
import { ownerOfTrack } from '@/engine/parameterGroups';
import type { KfPoint } from '@/engine/state';
import { KF_FIT_TOLS, setKfPrefs, usePrefs } from '@/persist/prefs';

/** How long an option change or an edit waits before the plan is made again (a burst of them makes one plan). */
export const PLAN_DEBOUNCE_MS = 120;

const MODES: { mode: FilterMode; label: string; title: string }[] = [
  { mode: 'fit', label: 'FIT CURVE', title: 'draw the stretch again as fewer keys on real eases — straight, bend, smooth, ease-in, ease-out — within the tolerance; a key never moves in time, cuts and steps stay' },
  { mode: 'thin', label: 'THIN', title: 'drop the keys the curve does not need, within the tolerance — cuts and steps stay' },
  { mode: 'decimate', label: 'DECIMATE', title: 'as few keys as KEYS allows: FIT at the smallest tolerance that meets it (shown after the error) — cuts and steps stay whole' },
];

const LINK_NOTE = 'FIT works per lane: LINKed components may stop sharing key beats';
const CAPPED_TITLE = 'a stretch of 20 beats or more is checked at 20,000 samples between its keys and at every key, not at every 1/1000 beat — the error is stated at those samples';

const plural = (n: number, one: string) => `${n.toLocaleString('en-US')} ${one}${n === 1 ? '' : 'S'}`;
const count = (n: number) => n.toLocaleString('en-US');

/** A typed key budget: a whole number, 2 or more — else null. */
function parseKeys(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return null;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= 2 ? n : null;
}

/**
 * The ghost of a plan: each lane as it would be, drawn inside its OWN stretch (its first to its last key, widened over
 * edge cuts) — never inside another lane's, where nothing changes on it. The shared list names every stretch once.
 */
function ghostOf(p: FilterPlan, label: string): KfGhost {
  const spans: { from: number; to: number }[] = [];
  const edits = p.lanes.map((l) => {
    const own = { from: l.base[l.result.i0][0], to: l.base[l.result.i1][0] };
    if (!spans.some((s) => s.from === own.from && s.to === own.to)) spans.push(own);
    return { trId: l.tr.id, keys: l.keys, spans: [own] };
  });
  return { edits, spans, label: `FILTER · ${label.toUpperCase()}` };
}

/** What a plan made for `mode` reads, and the lanes a DECIMATE left over its budget. */
function readoutOf(p: FilterPlan, mode: FilterMode, keep: number): { text: string; capped: boolean; over: string | null } {
  const capped = p.lanes.some((l) => l.result.boundCapped);
  let text = `${count(p.before)} → ${count(p.after)} keys · ${maxErrorText(p.maxError, capped)}`;
  let over: string | null = null;
  if (mode === 'decimate') {
    text += ` · tolerance ${filterNumber(Math.max(...p.lanes.map((l) => l.result.tol)))}`;
    const above = p.lanes.filter((l) => l.result.after > keep);
    if (above.length) {
      over = `${above.map((l) => `${l.tr.name.trim() || '(unnamed)'} keeps ${count(l.result.after)}`).join(', ')} — the cuts and steps inside stay whole`;
    }
  }
  return { text, capped, over };
}

export function KfFitBody({ keys, close, back }: { keys: readonly KfPoint[]; close: () => void; back?: () => void }) {
  const rev = useKeyframes((s) => s.rev);
  const tol = usePrefs((s) => s.kfFitTol);
  const [mode, setMode] = useState<FilterMode>('fit');
  // the lanes the selection filters, as they are now (the caption, DECIMATE's default budget, the LINK note) — read
  // again when the keys move (`rev`: the same keys array, other lanes)
  const lanes = useMemo(() => filterLanes(keys), [keys, rev]);
  const selected = lanes.reduce((n, l) => n + l.count, 0);
  const widest = lanes.reduce((n, l) => Math.max(n, l.i1 - l.i0 + 1), 0);
  const half = Math.max(2, Math.ceil(widest / 2));
  // DECIMATE's KEYS: the text being typed (null: the budget in use), and the last whole number typed (null: half)
  const [text, setText] = useState<string | null>(null);
  const [typed, setTyped] = useState<number | null>(null);
  const keep = typed ?? half;
  const arg = mode === 'decimate' ? keep : tol;
  const linked = lanes.some((l) => { const o = ownerOfTrack(l.tr.id); return !!o && o.group.linkKeyEdits && o.group.components.length > 1; });

  // the plan, with the mode and argument it was made for (a readout never mixes one mode's numbers with another's)
  const [plan, setPlan] = useState<{ p: FilterPlan | { refused: string }; mode: FilterMode; arg: number } | null>(null);
  const planned = useRef(false);
  useEffect(() => {
    const t = setTimeout(() => {
      planned.current = true;
      const p = planFilter(keys, mode, arg);
      setPlan({ p, mode, arg });
      showKfGhost('refused' in p ? null : ghostOf(p, filterLabel(mode, arg)));
    }, planned.current ? PLAN_DEBOUNCE_MS : 0);
    return () => clearTimeout(t);
  }, [keys, mode, arg, rev]);
  // the ghost goes with the body (APPLY, back, a close, the dialog re-targeted)
  useEffect(() => () => showKfGhost(null), []);

  const ready = !!plan && !('refused' in plan.p);
  const shown = plan && !('refused' in plan.p) ? readoutOf(plan.p, plan.mode, plan.mode === 'decimate' ? plan.arg : keep) : null;
  const cap = lanes.length ? `FILTER · ${plural(selected, 'KEY')} · ${plural(lanes.length, 'LANE')}` : `FILTER · ${plural(keys.length, 'KEY')}`;

  const onKeysKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur(); return; }
    // Esc puts the field back to the budget in use and stops there: the window's Esc must not also close the dialog
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setText(null); e.currentTarget.blur(); }
  };
  const apply = () => { applyFilter(keys, mode, arg); close(); };

  return (
    <>
      {back && <Item icon="‹" name="back" onClick={back} />}
      <div className="cap">{cap}</div>
      <Row cap="MODE">
        {MODES.map((m) => <Chip key={m.mode} on={mode === m.mode} title={m.title} onClick={() => setMode(m.mode)}>{m.label}</Chip>)}
      </Row>
      {mode !== 'decimate' && (
        <Row cap="TOLERANCE">
          {KF_FIT_TOLS.map((t) => (
            <Chip key={t} on={tol === t} title={`the curve may move by at most ${t} (0–1) — kept for next time on this device`} onClick={() => setKfPrefs({ kfFitTol: t })}>{String(t)}</Chip>
          ))}
        </Row>
      )}
      {mode === 'decimate' && (
        <Row cap={lanes.length > 1 ? 'KEYS · EACH LANE' : 'KEYS'}>
          <label className="kfm-num" title={`at most this many keys on ${lanes.length > 1 ? "each lane's" : 'the'} stretch, its first and last key included — ${count(half)} (half) unless typed; Enter applies the number, Esc puts it back`}>
            <span>AT MOST</span>
            <input type="text" inputMode="numeric" spellCheck={false} autoComplete="off" value={text ?? String(keep)} style={{ width: 56 }}
              onChange={(e) => { const v = e.target.value; setText(v); const n = parseKeys(v); if (n != null) setTyped(n); }}
              onBlur={() => setText(null)} onKeyDown={onKeysKey} />
          </label>
          {text != null && parseKeys(text) == null && <span className="kfm-rnote">a whole number, 2 or more</span>}
        </Row>
      )}
      <div className="kfm-row">
        {!plan && <div className="kfm-rnote">…</div>}
        {plan && 'refused' in plan.p && <div className="kfm-rnote">{plan.p.refused}</div>}
        {shown && <div className="kfm-rnote" title={shown.capped ? CAPPED_TITLE : 'measured at every 1/1000 beat and every key of the stretch'}>{shown.text}</div>}
        {shown?.over && <div className="kfm-rnote">{shown.over}</div>}
        {linked && <div className="kfm-rnote">{LINK_NOTE}</div>}
      </div>
      <div className="kfm-sep" />
      <Item icon="✓" name={`APPLY — ${filterLabel(mode, arg)}`} off={!ready} fg="#ff4d8f"
        title="one undo step — the selection moves to the keys written" onClick={apply} />
    </>
  );
}
