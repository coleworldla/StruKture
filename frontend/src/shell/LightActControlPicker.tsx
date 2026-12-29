/**
 * The control picker of EXPORT TO LIGHTACT — ROUTING's source picker turned around: search the
 * timeline for the control a lane should drive. Every control of every layer of the timeline is
 * listed under its layer and LightAct group ("Track 3 › Notch · Notch") with its id, the value the show has saved, what the node graph says it drives
 * and the lane that holds it now; the ones the writer cannot take stay findable, greyed, with
 * the reason. The track chips (T1 T2 …) — or "t2" / "track 2" typed into the search — narrow the
 * list to one track of the timeline. Picking a control another lane holds moves it (a control takes one lane).
 */
import { useMemo, useState } from 'react';
import type { LaBindingReport, LaBindingRow, LaVariable } from '@/engine/lightactTypes';
import { isBindable, rangeText, valueText, type TimelineLayer } from '@/engine/lightactExport';
import { playsKeys } from '@/engine/lightactKeys';

export interface ControlPickTarget {
  /** bind: add a control to the lane · remap: re-point one row · create: make a lane from the control */
  mode: 'bind' | 'remap' | 'create';
  trackId?: string;
  rowId?: string;
  title: string;
  x: number;
  y: number;
}

/** the picker's height on screen, for whoever places it */
export const PICKER_H = 330;

interface Item { v: LaVariable; group: string; drives: string; holder: string; current: boolean; text: string; track: number }

/** "t2", "T 2", "track2", "track 2" anywhere in the search is a track filter, not text to find. */
export function splitTrackQuery(q: string): { track: number | null; text: string } {
  const m = /(?:^|\s)(?:t|track)\s*(\d{1,3})(?=\s|$)/i.exec(q);
  return m ? { track: Number(m[1]), text: (q.slice(0, m.index) + ' ' + q.slice(m.index + m[0].length)).trim() } : { track: null, text: q.trim() };
}

/** What the layer's node graph says a control feeds, in LightAct's words. */
export function controlDrives(report: LaBindingReport | null, variableId: number): string {
  const b = report?.variables.find((x) => x.variable_id === variableId);
  if (!b) return '';
  if (b.status === 'direct' && b.targets.length) return `Notch › ${b.targets.map((t) => t.input_name).join(', ')}`;
  const c = (b.consumers ?? []).map((x) => `${x.input_name || 'an input'} of ${x.node_name || `node ${x.node_id}`}`);
  return [...new Set(c)].join(' · ');
}

export function ControlPicker({ target, layers, reports, rows, laneName, onPick, onClose }: {
  target: ControlPickTarget; layers: readonly TimelineLayer[]; reports: Readonly<Record<number, LaBindingReport | null>>; rows: readonly LaBindingRow[];
  laneName: (trackId: string) => string; onPick: (variableId: number) => void; onClose: () => void;
}) {
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [at, setAt] = useState(0);
  const [chip, setChip] = useState<number | null>(null);
  const currentId = target.rowId ? rows.find((r) => r.id === target.rowId)?.variableId : undefined;
  const items = useMemo<Item[]>(() => layers.flatMap((tl) => tl.layer.variables.map((v) => {
    const held = rows.find((r) => r.variableId === v.id && !r.excluded);
    const holder = held ? laneName(held.sourceTrackId) : '';
    const drives = controlDrives(reports[tl.layer.id] ?? null, v.id);
    // with several layers a control is "Track 3 › Notch · Notch › cut_threshold": the layer is part of where it is
    const group = `${layers.length > 1 ? `${tl.label} · ` : ''}${v.variable_group_name || 'controls'}`;
    return { v, group, drives, holder, current: v.id === currentId, text: `${group} ${v.name} ${v.id} ${drives} ${holder}`.toLowerCase(), track: tl.trackNumber };
  })), [layers, reports, rows, laneName, currentId]);
  const typed = splitTrackQuery(q);
  const track = typed.track ?? chip;
  const tracks = [...new Map(layers.map((tl) => [tl.trackNumber, tl])).values()].map((tl) => ({ n: tl.trackNumber, name: tl.trackName, layers: layers.filter((x) => x.trackNumber === tl.trackNumber).map((x) => x.layer.name || String(x.layer.id)) }));
  const words = typed.text.toLowerCase().split(/\s+/).filter(Boolean);
  // a control that points at an object (a Mapping) is pickable too — as a CHOICE — but a lane is not made from one
  const usable = (i: Item) => isBindable(i.v) && !(target.mode === 'create' && (i.holder || i.v.reference));
  // a search looks through everything; the unfiltered list starts with what can take a curve
  const shown = items.filter((i) => (track === null || i.track === track) && (words.length ? words.every((w) => i.text.includes(w)) : all || isBindable(i.v)));
  const pickable = shown.filter(usable);
  const cursor = Math.min(at, Math.max(0, pickable.length - 1));
  const choose = (i: Item) => { if (usable(i)) { onPick(i.v.id); onClose(); } };
  const W = 400, H = PICKER_H;
  const left = Math.max(8, Math.min(window.innerWidth - W - 8, target.x));
  const top = Math.max(8, Math.min(window.innerHeight - H - 8, target.y));
  let lastGroup = '';
  return (
    <>
      <div className="la-pickscrim" onClick={(e) => { e.stopPropagation(); onClose(); }} onContextMenu={(e) => { e.preventDefault(); onClose(); }} />
      <div className="srcpick la-pick" style={{ left, top, width: W }} onClick={(e) => e.stopPropagation()}>
        <div className="la-picktitle">{target.title}</div>
        <div className="srcpick-search">
          <span>⌕</span>
          <input autoFocus value={q} placeholder="search the timeline's controls — t2, layer, group, name, id, what it drives… (Enter picks the first)" spellCheck={false}
            onChange={(e) => { setQ(e.target.value); setAt(0); }}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Escape') onClose();
              else if (e.key === 'Enter' && pickable[cursor]) choose(pickable[cursor]);
              else if (e.key === 'ArrowDown') { e.preventDefault(); setAt(Math.min(pickable.length - 1, cursor + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setAt(Math.max(0, cursor - 1)); }
            }} />
        </div>
        {tracks.length > 1 && (
          <div className="la-picktracks" title="narrow the list to one track of the timeline — or type t2 / track 2 in the search">
            <span className={`la-picktrack${track === null ? ' on' : ''}`} onClick={() => { setChip(null); setAt(0); }}>ALL</span>
            {tracks.map((t) => (
              <span key={t.n} className={`la-picktrack${track === t.n ? ' on' : ''}`} title={`${t.name} · ${t.layers.join(', ')}`} onClick={() => { setChip(chip === t.n && typed.track === null ? null : t.n); setAt(0); }}>T{t.n}</span>
            ))}
            {typed.track !== null && !tracks.some((t) => t.n === typed.track) && <span className="la-picktrack none">no track {typed.track}</span>}
          </div>
        )}
        <div className="srcpick-list la-picklist">
          {shown.map((i) => {
            const head = i.group !== lastGroup ? <div key={`g_${i.group}_${i.v.id}`} className="la-pickgrp">{i.group}</div> : null;
            lastGroup = i.group;
            const ok = usable(i);
            const on = ok && pickable[cursor] === i;
            return [head, (
              <div key={i.v.id} className={`srcpick-item la-pickitem${ok ? '' : ' off'}${on ? ' at' : ''}${i.current ? ' cur' : ''}`}
                title={i.v.reference ? (target.mode === 'create' ? 'a lane is not made from a control that points at an object — bind a lane to it instead' : `${i.v.reference.kind === 'enum' ? (i.v.reference.fromBlock ? `a numbered choice — LightAct gave it no range, the Notch block says ${i.v.reference.min}–${i.v.reference.max}; the export sets that on the control` : 'a numbered choice') : 'points at an object'}, not a value (now: ${i.v.reference.options.find((o) => o.id === i.v.reference!.current)?.name ?? 'none'}) — the lane switches it between the ${i.v.name.toLowerCase()}s you choose on its row`) : !i.v.import_supported ? (i.v.unsupported_reason ?? 'this control cannot take imported curves') : i.holder && target.mode === 'create' ? `already driven by ${i.holder}` : i.holder && !i.current ? `driven by ${i.holder} now — picking it moves it to this lane (a control takes one lane)` : i.drives || 'nothing in the layer\'s graph reads this control'}
                onMouseEnter={() => { const k = pickable.indexOf(i); if (k >= 0) setAt(k); }} onClick={() => choose(i)}>
                <div className="la-pickname">{i.v.name}</div>
                <div className="la-pickid">{i.v.id}{playsKeys(i.v) && i.v.import_supported ? ` · ${i.v.lightact_keys!.keys} keys in LightAct` : typeof i.v.current_value === 'number' ? ` · now ${valueText(i.v)}${i.v.range ? `, ${rangeText(i.v)}` : ''}` : ''}</div>
                <div className="la-pickdrives">{i.v.reference ? `⇉ a choice of ${i.v.reference.options.length} · now ${i.v.reference.options.find((o) => o.id === i.v.reference!.current)?.name ?? 'none'}` : !i.v.import_supported ? 'cannot take curves' : i.drives ? `→ ${i.drives}` : ''}</div>
                {i.holder && <div className={`la-pickheld${i.current ? ' cur' : ''}`}>{i.current ? 'THIS ROW' : i.holder}</div>}
              </div>
            )];
          })}
          {!shown.length && <div className="srcpick-empty">no control of this timeline matches</div>}
        </div>
        <div className={`srcpick-addr la-pickfoot${all ? ' keep' : ''}`} onClick={() => setAll(!all)} title="the controls that cannot take a curve — a layer's own start and length, a text, a picture, a number with no range — are left out of the list until you search for them or switch this on">
          <span className="srcpick-addrchip">{all || words.length ? 'ALL CONTROLS' : 'CAN TAKE CURVES'}</span>
          <span className="srcpick-addrval">{pickable.length} to pick from · {items.length} on {layers.length === 1 ? 'this layer' : `${layers.length} layers`}{words.length ? ' · a search looks through all of them' : ''}</span>
        </div>
      </div>
    </>
  );
}
