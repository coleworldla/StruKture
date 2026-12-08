/**
 * BEAT GATES [0.42.0] — a route's GATE editor, under its ROUTING row (the RESPONSE editor's shell): what opens the route,
 * REPEAT every N beats or bars STARTING ON a beat, how long each opening lasts (LENGTH, in beats or bars — it follows the
 * tempo), and how it leaves (SEND: STREAM or EDGES; a MIDI NOTE route plays notes, a DMX route a level). A draft until
 * APPLY, one undo step; Esc cancels, Enter (outside a field) applies a valid draft. It changes ROUTING's live output only.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { compileGate, gateClockOf, gateDeckName, gatePreview, gateSourceProblem, gateSpanText, GATE_LIMITS, newGateDraft, onKindOf, opensWords, sourceFamily, validateRouteGate, type CompiledGate, type GateLength, type GateSend, type GateUnit, type RouteGate } from '@/engine/routeGate';
import { frameIndex, parseDmxAddr, routeKindChoice, routeLive, type Mapping } from '@/engine/routing';
import { overrideDmxSharers } from '@/engine/gateRuntime';
import { gateReport } from '@/engine/gateEdges';
import { GATE_WHY_TEXT } from '@/engine/gateState';
// (the playhead, or a running FILLER's place in its loop [0.58.0])
import { engineNow as now } from '@/engine/fillers';
import './routeResponse.css';
import './routeGate.css';

export const GATE_HELP = {
  opens: 'What opens this GATE: the ON· sources on their own line, AN·KICK, LYRIC·WORD, DECK·HIT and the NOTE· lanes on each of their hits or notes, a deck\'s ONSET or BEAT PULSE on each onset or beat of the song it plays, a live pulse — ESS·ONSET, ESS·BEAT, RT·onset, a plugin\'s hit or pulse lane — each time it rises past half, any other source only with REPEAT.',
  enabled: 'Keep these settings but let the route play as if it had no GATE of its own (an ON· source or a MIDI NOTE route then uses its own).',
  repeat: 'Open it every N beats or bars, counted song-wide from bar 1 — a tempo marker never starts the count again. On ON·BEAT, ON·BAR and ON·PHRASE it replaces the source\'s own beat and opens with a value of 1.',
  every: 'How far apart the openings are: ½ beat for eighths, ¼ beat for sixteenths, 2 bars for every other bar. Beats in quarter beats, bars in whole bars.',
  startingOn: 'The beat it opens on, from the line: every 2 beats STARTING ON 2 is the 2 and the 4; 1½ is the and.',
  drawn: 'Each SIGNAL NOTE\'s own length.',
  length: 'How long each opening lasts, 1/16 beat to 64 bars — it follows the tempo. A bar is 4 beats. A new opening always ends the one before.',
  // (X20: a new GATE starts on EDGES for a source that fires on its own, on STREAM for a level — newGateDraft)
  stream: 'While open the route sends its value at every send, as routes always have; closed, a 0 at every send. Openings and closings also leave at once. A new GATE starts here for a level source, such as AN·ENERGY.',
  edges: 'One message as it opens — the value then — and a 0 as it closes, nothing between: for receivers that fire on every message, such as an Arena clip connect or a LightAct cue. An opening whose value is 0 sends nothing. A new GATE starts here for a source that fires on its own — an ON· source, a hit, a NOTE· lane or a pulse such as ESS·ONSET.',
  remove: 'Take the GATE off: the route sends its source as before. One undo step.',
  cancel: 'Close without changing the route.',
  apply: 'Commit this GATE to the route — one undo step. It changes ROUTING\'s OSC, MIDI and DMX only.',
} as const;
export const GATE_STALE = 'This GATE changed elsewhere. Cancel and reopen it.';
export const GATE_BAKERS_NOTE = 'LIGHTACT BRIDGE, NOTCH BRIDGE, UNREAL BRIDGE and RESOLUME TIMELINE LIVE play the lane ungated — KEYFRAMES › GENERATOR › RHYTHM bakes a rhythm into a lane.';

/** the LENGTH chips, then the number */
const LENGTH_CHIPS: { label: string; n: number; unit: GateUnit }[] = [
  { label: '¼ BEAT', n: 0.25, unit: 'beat' }, { label: '½ BEAT', n: 0.5, unit: 'beat' }, { label: '1 BEAT', n: 1, unit: 'beat' }, { label: '2 BEATS', n: 2, unit: 'beat' },
  { label: '1 BAR', n: 1, unit: 'bar' }, { label: '2 BARS', n: 2, unit: 'bar' }, { label: '4 BARS', n: 4, unit: 'bar' },
];

/** the editor's draft as its controls have it: a number may be typed half-way (NaN), validation says so */
interface Draft { enabled: boolean; repeatOn: boolean; everyN: number; everyUnit: GateUnit; offsetBeats: number; drawn: boolean; lenN: number; lenUnit: GateUnit; send: GateSend }
function draftOf(g: RouteGate, onSection: boolean): Draft {
  const len = g.length === 'drawn' ? null : g.length;
  return {
    enabled: g.enabled,
    // (ON·SECTION takes no REPEAT: its control is hidden, so a REPEAT left from another source is not carried)
    repeatOn: !!g.repeat && !onSection,
    everyN: g.repeat?.every.n ?? 1, everyUnit: g.repeat?.every.unit ?? 'beat', offsetBeats: g.repeat?.offsetBeats ?? 0,
    drawn: !len, lenN: len?.n ?? 1, lenUnit: len?.unit ?? 'beat', send: g.send,
  };
}
const gateOf = (d: Draft, enabled = d.enabled) => ({
  version: 1, enabled,
  length: (d.drawn ? 'drawn' : { n: d.lenN, unit: d.lenUnit }) as GateLength,
  repeat: d.repeatOn ? { every: { n: d.everyN, unit: d.everyUnit }, offsetBeats: d.offsetBeats } : null,
  send: d.send,
});
const num = (s: string) => (s === '' ? NaN : Number(s));
/** a cut LENGTH in the unit it was set in, when it comes to whole bars */
const cutText = (own: GateUnit, beats: number) => (own === 'bar' && Math.abs(beats % 4) < 1e-9 ? gateSpanText({ n: beats / 4, unit: 'bar' }) : gateSpanText(beats));
/** where Enter is the element's own (a field types, a button clicks itself): APPLY only from anywhere else */
const TEXT_FIELD = 'textarea,select,button,input:not([type="checkbox"]):not([type="radio"])';

export function RouteGateEditor({ route, initial, onApply, onCancel }: {
  route: Mapping; initial?: RouteGate;
  onApply: (g: RouteGate | null) => { changed: boolean; error?: string };
  onCancel: () => void;
}) {
  const onSection = onKindOf(route.curve) === 'section';
  const [draft, setDraft] = useState<Draft>(() => draftOf(initial ?? newGateDraft(route), onSection));
  const [error, setError] = useState('');
  const initialKey = useRef(JSON.stringify(initial));
  const stale = initialKey.current !== JSON.stringify(initial);
  // "Now", four times a second
  const [, setBeat] = useState(0);
  useEffect(() => { const t = setInterval(() => setBeat((n) => n + 1), 250); return () => clearInterval(t); }, []);
  const update = (patch: Partial<Draft>) => { setDraft((d) => ({ ...d, ...patch })); setError(''); };

  const checked = useMemo(() => validateRouteGate(gateOf(draft)), [draft]);
  const problem = checked.ok && checked.gate.enabled ? gateSourceProblem(checked.gate, route) : '';
  // the draft as it plays once ENABLED (the words and the preview describe it even while ENABLED is off)
  const cg = useMemo(() => { const on = validateRouteGate(gateOf(draft, true)); return on.ok ? compileGate({ ...route, gate: on.gate }) : null; }, [draft, route]);
  // what the source opens on by itself, REPEAT aside (its LENGTH and SEND do not change that)
  const own = useMemo(() => { const g = validateRouteGate({ version: 1, enabled: true, length: { n: 1, unit: 'beat' }, repeat: null, send: 'edges' }); return g.ok ? compileGate({ ...route, gate: g.gate }) : null; }, [route]);
  const implicit = useMemo(() => compileGate({ ...route, gate: undefined }), [route]);
  const kind = routeKindChoice(route);
  const notesLane = sourceFamily(route.curve) === 'notes';
  const clock = gateClockOf(route.curve);

  const commit = (g: RouteGate | null) => {
    if (stale) return;
    const result = onApply(g);
    if (result.error) setError(result.error); else onCancel();
  };
  const canApply = !stale && checked.ok && !problem;
  const apply = () => { if (canApply && checked.ok) commit(checked.gate); };

  const ownWords = own?.trigger ? opensWords(own.trigger, route.src)
    : draft.repeatOn ? `nothing of its own — ${route.src} has no beats or hits; REPEAT opens it`
      : `nothing — ${route.src} has no beats or hits of its own; switch REPEAT on`;
  const report = gateReport(route.id);
  const live = report ? null : (() => { const t = now(); return routeLive(route, t, frameIndex(t)).gate; })();
  const nowText = report
    ? `Now: ${report.open ? 'open' : `closed — ${GATE_WHY_TEXT[report.why ?? 'between']}`}${report.nextOpenInSec != null ? ` · next opening in ${report.nextOpenInSec.toFixed(2)} s` : ''}`
    : live ? `Now: ${live.open ? 'open' : `closed — ${GATE_WHY_TEXT[live.why ?? 'between']}`}`
      : route.on ? 'Now: no GATE plays on this route' : 'Now: the route is off';
  const preview = cg ? gatePreview(cg) : null;
  const slot = route.kind === 'DMX' ? parseDmxAddr(route.addr) : null;
  const sharers = slot ? overrideDmxSharers(route.id) : [];
  const heading = clock.kind === 'deck'
    ? `on ${gateDeckName(clock.sel)}'s beat grid · with its AHEAD · live output only`
    : 'on the song\'s BPM / BEAT GRID · 4/4 · live output only';
  const lenText = gateSpanText(draft.drawn ? 'drawn' : { n: draft.lenN, unit: draft.lenUnit });

  return <div role="dialog" aria-label="Route GATE" className="rt-response-editor rt-gate-editor" onKeyDown={(e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); onCancel(); return; }
    if (e.key === 'Enter' && !(e.target instanceof Element && e.target.matches(TEXT_FIELD))) { e.preventDefault(); apply(); }
  }}>
    <div className="rt-response-heading"><b>GATE</b><span>{heading}</span></div>
    <div className="rg-body">
      <div className="rg-row"><span className="rg-lbl">OPENS</span><span className="rg-opens" data-help-title="OPENS" data-help={GATE_HELP.opens}>{ownWords}</span></div>
      <div className="rg-row">
        <label className="rg-check"><input type="checkbox" aria-label="ENABLED" data-help={GATE_HELP.enabled} checked={draft.enabled} onChange={(e) => update({ enabled: e.target.checked })} />ENABLED</label>
        {!onSection && <label className="rg-check"><input type="checkbox" aria-label="REPEAT" data-help={GATE_HELP.repeat} checked={draft.repeatOn} onChange={(e) => update({ repeatOn: e.target.checked })} />REPEAT</label>}
      </div>
      {draft.repeatOn && <div className="rg-row">
        <label className="rg-field">EVERY<input type="number" aria-label="EVERY" data-help={GATE_HELP.every}
          min={draft.everyUnit === 'beat' ? GATE_LIMITS.everyMinBeats : GATE_LIMITS.everyMinBars} max={draft.everyUnit === 'beat' ? GATE_LIMITS.everyMaxBeats : GATE_LIMITS.everyMaxBars}
          step={draft.everyUnit === 'beat' ? GATE_LIMITS.everyStepBeats : 1} value={Number.isNaN(draft.everyN) ? '' : draft.everyN} onChange={(e) => update({ everyN: num(e.target.value) })} />
          <select aria-label="EVERY unit" data-help={GATE_HELP.every} value={draft.everyUnit}
            onChange={(e) => { const unit = e.target.value as GateUnit; update({ everyUnit: unit, everyN: unit === 'bar' ? Math.max(1, Math.round(draft.everyN) || 1) : draft.everyN }); }}>
            <option value="beat">BEATS</option><option value="bar">BARS</option>
          </select></label>
        <label className="rg-field">STARTING ON<input type="number" aria-label="STARTING ON" data-help={GATE_HELP.startingOn} min={1} step={GATE_LIMITS.offsetStepBeats}
          value={Number.isNaN(draft.offsetBeats) ? '' : draft.offsetBeats + 1} onChange={(e) => update({ offsetBeats: num(e.target.value) - 1 })} /></label>
        <span className="rg-sentence">→ {cg ? opensWords(cg.trigger, route.src) : '…'}</span>
      </div>}
      <div className="rg-row rg-length"><span className="rg-lbl">LENGTH</span>
        {notesLane && !draft.repeatOn && <button type="button" className={`rg-chip${draft.drawn ? ' on' : ''}`} aria-pressed={draft.drawn} data-help={GATE_HELP.drawn} onClick={() => update({ drawn: true })}>AS DRAWN</button>}
        {LENGTH_CHIPS.map((c) => {
          const on = !draft.drawn && draft.lenUnit === c.unit && draft.lenN === c.n;
          return <button type="button" key={c.label} className={`rg-chip${on ? ' on' : ''}`} aria-pressed={on} data-help={`Set LENGTH to ${gateSpanText({ n: c.n, unit: c.unit })} — it follows the tempo.`}
            onClick={() => update({ drawn: false, lenN: c.n, lenUnit: c.unit })}>{c.label}</button>;
        })}
        {/* min is the spinner's step base: in BARS a quarter bar, so it steps on quarter bars (a finer one can be typed) */}
        <input type="number" aria-label="LENGTH" data-help={GATE_HELP.length} min={draft.lenUnit === 'beat' ? GATE_LIMITS.lengthMinBeats : 0.25}
          max={draft.lenUnit === 'beat' ? GATE_LIMITS.lengthMaxBeats : GATE_LIMITS.lengthMaxBeats / 4} step={draft.lenUnit === 'beat' ? GATE_LIMITS.lengthStepBeats : 0.25}
          value={draft.drawn || Number.isNaN(draft.lenN) ? '' : draft.lenN} placeholder={draft.drawn ? 'as drawn' : ''} onChange={(e) => update({ drawn: false, lenN: num(e.target.value) })} />
        <select aria-label="LENGTH unit" data-help={GATE_HELP.length} value={draft.lenUnit} onChange={(e) => update({ drawn: false, lenUnit: e.target.value as GateUnit })}>
          <option value="beat">BEATS</option><option value="bar">BARS</option>
        </select>
      </div>
      <div className="rg-row"><span className="rg-lbl">SEND</span>
        {kind === 'MIDI NOTE' ? <span className="rg-sendtext">NOTES — note-on as it opens (velocity from the value; 0 plays nothing), note-off as it closes</span>
          : kind === 'DMX' ? <span className="rg-sendtext">LEVEL — the value while open, 0 while closed, with the routes (25–66 ms)</span>
            : (['stream', 'edges'] as const).map((s) => <button type="button" key={s} className={`rg-chip${draft.send === s ? ' on' : ''}`} aria-pressed={draft.send === s} data-help={GATE_HELP[s]} onClick={() => update({ send: s })}>{s.toUpperCase()}</button>)}
      </div>
      {preview && <div className="rg-row rg-preview">
        <svg className="rt-gate-preview" viewBox="0 0 208 22" role="img" aria-label={`GATE over two bars — ${preview.caption}`}>
          {preview.windows.map((w, i) => <rect key={i} x={4 + w.from * 25} y={5} width={Math.max(1, (w.to - w.from) * 25)} height={12} />)}
          {Array.from({ length: 9 }, (_, k) => <line key={k} x1={4 + k * 25} x2={4 + k * 25} y1={k % 4 === 0 ? 1 : 15} y2={21} strokeWidth={k % 4 === 0 ? 1.5 : 1} />)}
        </svg>
        <span className="rg-caption">{preview.caption}</span>
      </div>}
      <div className="rg-now" role="status">{nowText}</div>
      {cg?.clamped && cg.lenBeats !== 'drawn' && !draft.drawn && <div className="rg-note">LENGTH {lenText} reaches the next opening — cut to {cutText(draft.lenUnit, cg.lenBeats)}, so each close goes out right before the next opening (a note-off before the next note-on).</div>}
      {slot && sharers.length > 0 && <div className="rg-note">U{slot.universe} · Ch {slot.ch} is shared with {sharers.map((s) => s.src).join(', ')} — the higher level wins, so a closed gate cannot dark that channel.</div>}
      <div className="rg-note rg-bakers">{GATE_BAKERS_NOTE}</div>
    </div>
    {(stale || error || !checked.ok || problem) && <p role="alert">{stale ? GATE_STALE : error || (!checked.ok ? checked.error : problem)}</p>}
    <div className="rt-response-actions">
      {route.gate && <button type="button" disabled={stale} onClick={() => commit(null)}
        data-help={implicit ? `Back to this source's own GATE: ${implicit.label}. One undo step.` : GATE_HELP.remove}>{implicit ? 'DEFAULT' : 'REMOVE'}</button>}
      <span /><button type="button" data-help={GATE_HELP.cancel} onClick={onCancel}>CANCEL</button>
      <button type="button" className="rr-apply" disabled={!canApply} data-help={GATE_HELP.apply} onClick={apply}>APPLY</button>
    </div>
  </div>;
}

/**
 * The GATE chip on a route's row: `GATE` (none), `GATE ●` (its own), `GATE ○` (an ON· source's or a MIDI NOTE route's own),
 * `GATE ◌` (its own, ENABLED off), `GATE !` (nothing opens the gate it plays). `cg` = the gate it plays (compiledGateOf).
 */
export function gateChipState(m: Mapping, cg: CompiledGate | null): { label: string; cls: '' | 'on' | 'dflt' | 'off' | 'warn'; help: string } {
  if (cg && !cg.trigger) return { label: 'GATE !', cls: 'warn', help: `This GATE never opens — ${cg.problem ?? `${m.src} has no beats or hits of its own.`} Click to set one.` };
  if (m.gate && !m.gate.enabled) {
    // its own settings as they would play — kept while ENABLED is off
    const asOn = validateRouteGate({ ...m.gate, enabled: true });
    const label = (asOn.ok ? compileGate({ ...m, gate: asOn.gate })?.label : null) ?? cg?.label ?? 'none';
    return { label: 'GATE ◌', cls: 'off', help: `${m.src} · GATE: ${label} — ENABLED is off, so the route plays as if it had none. Click to edit LENGTH, REPEAT, STARTING ON and SEND.` };
  }
  if (!cg) return { label: 'GATE', cls: '', help: GATE_CHIP_HELP };
  return { label: cg.implicit ? 'GATE ○' : 'GATE ●', cls: cg.implicit ? 'dflt' : 'on', help: `${m.src} · GATE: ${cg.label}. Click to edit LENGTH, REPEAT, STARTING ON and SEND.` };
}
export const GATE_CHIP_HELP = 'Open and close this route on the beat: what opens it, how long it stays open — a LENGTH in beats or bars that follows the tempo — and SEND STREAM or EDGES. Closed it sends exactly 0. It follows the song\'s BPM / BEAT GRID (DECK· routes: their deck\'s grid).';
