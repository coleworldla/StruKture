/**
 * LIVE OVERRIDE [0.42.0] in ROUTING — a route's live value (IN → OUT) and, while it is overridden, the OVERRIDE strip under
 * its row. Double-click the value (or Enter on it) to OVERRIDE the route with the OUT it shows (before BLACKOUT — N8), then
 * type or drag another; double-click again or ✕ RELEASE to let it follow its source. Right-click opens the route menu with
 * OVERRIDE / RELEASE OVERRIDE and the routes that can be made from the row's source. The frame loop writes the meter, the
 * IN → OUT text and the GATE state (map_ / mapio_ / mapg_): nothing React goes inside them.
 */
import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { frameIndex, parseDmxAddr, routeArgType, routeIntsOf, routeKindChoice, routeLive, routeSources, type Mapping, type RouteSource } from '@/engine/routing';
import { intShare, wholeNumber } from '@/engine/routeInts';
// (the playhead, or a running FILLER's place in its loop [0.58.0]: an OVERRIDE starts at the OUT the row shows)
import { engineNow as now } from '@/engine/fillers';
import { overrideDmxSharers, releaseRouteOverride, setRouteOverride } from '@/engine/gateRuntime';
import { noteName, noteVelocity, parseMidiNoteAddr } from '@/engine/noteOut';
import { dmxLevel } from '@/engine/artnet';
import { usePerform } from '@/engine/perform';
import { applyValueEntry, parseValueEntry } from '@/engine/songTime';
import { openRouteMenu } from '@/shell/routeMenuStore';
import type { CompiledGate } from '@/engine/routeGate';
import { refFor } from './Perform';
import './routeGate.css';

export const READOUT_HELP = 'IN is the source at the playhead, OUT what this route sends now — after RESPONSE, GATE, INT and BLACKOUT. Double-click (or Enter) to OVERRIDE it: the route sends the OUT it shows, then a value you type or drag, outlined amber, never saved; double-click again or ✕ RELEASE to release it. Right-click: OVERRIDE, or make another route from this source.';
export const READOUT_HELP_OFF = 'IN is the source at the playhead, OUT what this route sends now. Switch the route on to OVERRIDE it. Right-click: make another route from this source.';
export const OVR_TAG_HELP = 'This route sends a value set by hand, not its source, until it is released — double-click the value or ✕ RELEASE. Never saved. BLACKOUT still sends 0 over it; PANIC, switching the route off, removing it and its song leaving release it.';
export const STATE_HELP = 'Whether this route\'s GATE is open now — ● OPEN while it is, ○ and why while it is not: between openings, the song stopped, scrubbing or switching, no beat grid, a DECK· route\'s deck stopped, BLACKOUT, an OVERRIDE, nothing opening it, no MIDI output.';
export const OVR_VALUE_HELP = 'The value this route sends while overridden, 0–1 — 0.5, 50%, +0.1, *2, or i to invert; Enter sends it. An INT route sends 0 or 1, a MIDI NOTE route plays the value as velocity (0 = note-off), DMX shows its 0–255 beside it.';
export const OVR_RELEASE_HELP = 'Release the OVERRIDE: the route follows its source again — sent once at once; an EDGES or MIDI NOTE route sends its 0 or note-off and waits for its next beat.';

/** the row's source as the route menu offers it (a source no longer listed keeps the row's own name and colour) */
export function sourceOf(m: Mapping): RouteSource {
  return routeSources().find((s) => s.v === m.curve) ?? { v: m.curve, name: m.src, color: m.color, group: '' };
}

/** a MIDI NOTE route's OVERRIDE while it is dragged: the strip shows it, the route plays it as the pointer lets go */
const useOverrideDraft = create<{ id: string | null; v: number }>(() => ({ id: null, v: 0 }));
/** the row whose OVERRIDE strip takes the keyboard as it appears (a double-click or Enter just set it) */
let focusStrip: string | null = null;

const r3 = (v: number) => Math.round(v * 1000) / 1000;
const isInt = (m: Mapping) => m.kind === 'OSC' && routeArgType(m) === 'i';

/**
 * A row's live value: the meter, IN → OUT and (gated routes) the GATE state, all written by the frame loop. Double-click or
 * Enter toggles the OVERRIDE; while overridden, a drag along the meter sets it (an INT route snaps to its whole numbers; a MIDI NOTE
 * route shows the value in its strip and plays it when the pointer lets go).
 */
export function RouteReadout({ m, cg, ovr }: { m: Mapping; cg: CompiledGate | null; ovr: number | null }) {
  const drag = useRef<{ x0: number; moved: boolean } | null>(null);
  const note = routeKindChoice(m) === 'MIDI NOTE';
  const toggle = () => {
    if (!m.on) return;
    if (ovr != null) { releaseRouteOverride(m.id, 'by hand'); return; }
    const t = now();
    focusStrip = m.id;
    // N8: the OUT before BLACKOUT — an OVERRIDE set during BLACKOUT is not a 0
    const r = setRouteOverride(m.id, routeLive(m, t, frameIndex(t)).beforeOverride ?? 0);
    if (!r.ok) focusStrip = null;
  };
  const valueAt = (el: HTMLElement, x: number) => {
    const r = el.getBoundingClientRect();
    const v = r.width > 0 ? Math.min(1, Math.max(0, (x - r.left) / r.width)) : 0;
    return isInt(m) ? intShare(v, routeIntsOf(m)) : r3(v);
  };
  const onDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    drag.current = { x0: e.clientX, moved: false };
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* (no capture: the moves still reach the meter) */ }
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || (!d.moved && Math.abs(e.clientX - d.x0) <= 3)) return;
    d.moved = true;
    const v = valueAt(e.currentTarget, e.clientX);
    if (note) useOverrideDraft.setState({ id: m.id, v });
    else setRouteOverride(m.id, v);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moved || !note) return;
    const draft = useOverrideDraft.getState();
    useOverrideDraft.setState({ id: null });
    if (draft.id === m.id) setRouteOverride(m.id, draft.v);
  };
  return (
    <div className={`rt-response-readout${ovr != null ? ' ovr' : ''}`} role="button" tabIndex={0}
      aria-label={`${m.src} live value — ${ovr != null ? 'double-click to release the OVERRIDE' : 'double-click to OVERRIDE it'}`}
      data-help-title="Live value" data-help={m.on ? READOUT_HELP : READOUT_HELP_OFF} data-help-shortcut="Double-click · Enter · Right-click"
      onDoubleClick={toggle} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); toggle(); } }}
      onContextMenu={(e) => openRouteMenu(e, [sourceOf(m)], 'ROUTING', { routeId: m.id })}>
      {ovr != null && <span className="rt-ovr-tag" data-help-title="OVERRIDE" data-help={OVR_TAG_HELP}>OVERRIDE</span>}
      <div className="rt-meter" onPointerDown={ovr != null ? onDown : undefined} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => { drag.current = null; useOverrideDraft.setState({ id: null }); }}>
        <div ref={refFor(`map_${m.id}`)} style={{ background: m.color }} />
      </div>
      {cg && <span className="rt-gate-state" ref={refFor(`mapg_${m.id}`)} data-help-title="GATE state" data-help={STATE_HELP} />}
      <span className="rt-response-values" ref={refFor(`mapio_${m.id}`)}>IN 0.000 → OUT 0.000</span>
    </div>
  );
}

/**
 * Under an overridden row: the value (typed in the app's value grammar, ↑ / ↓ to step), what it replaces, ✕ RELEASE, and
 * what the operator must know — a DMX channel another route shares (the higher level goes out), the note a MIDI NOTE route
 * plays, BLACKOUT sending 0 over it for now.
 */
export function RouteOverrideStrip({ m, ovr }: { m: Mapping; ovr: number }) {
  const draft = useOverrideDraft((s) => (s.id === m.id ? s.v : null));
  const blackout = usePerform((s) => s.blackout);
  const [text, setText] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focusStrip !== m.id) return;
    focusStrip = null;
    input.current?.focus();
    input.current?.select();
  });
  const note = routeKindChoice(m) === 'MIDI NOTE';
  const v = draft ?? ovr;
  const parsed = text === null ? null : parseValueEntry(text);
  const reason = err || (parsed && !parsed.ok ? parsed.reason : '');
  const send = (x: number) => {
    const r = setRouteOverride(m.id, x);
    setErr(r.ok ? '' : r.error);
    if (r.ok) setText(null);
  };
  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault(); e.stopPropagation();
      if (parsed?.ok) send(applyValueEntry(v, parsed));
    } else if (e.key === 'Escape') {
      // the text goes back to the value; the OVERRIDE stays
      e.preventDefault(); e.stopPropagation();
      setText(null); setErr('');
      input.current?.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault(); e.stopPropagation();
      const base = parsed?.ok ? applyValueEntry(v, parsed) : v;
      const next = r3(Math.min(1, Math.max(0, base + (e.key === 'ArrowUp' ? 1 : -1) * (e.shiftKey ? 0.1 : 0.01))));
      // (a MIDI NOTE route plays a change on Enter only: a note per arrow press would retrigger it every step)
      if (note) setText(next.toFixed(3)); else send(next);
    }
  };
  const dmx = m.kind === 'DMX' ? parseDmxAddr(m.addr) : null;
  const sharers = dmx ? overrideDmxSharers(m.id) : [];
  const n = note ? parseMidiNoteAddr(m.addr) : null;
  const vel = noteVelocity(v);
  return (
    <div className="rt-ovr-strip" role="group" aria-label={`${m.src} OVERRIDE`} data-route-ovr={m.id}>
      <b className="rt-ovr-label">OVERRIDE</b>
      <input ref={input} className="rt-ovr-val" type="text" aria-label="OVERRIDE value" spellCheck={false}
        value={text ?? v.toFixed(3)} aria-invalid={reason ? true : undefined} title={reason || undefined}
        data-help-title="OVERRIDE value" data-help={OVR_VALUE_HELP}
        onChange={(e) => { setText(e.target.value); setErr(''); }} onKeyDown={onKey} onBlur={() => { setText(null); setErr(''); }} />
      {m.kind === 'DMX' && <span className="rt-ovr-eq">= {dmxLevel(v)}</span>}
      {isInt(m) && <span className="rt-ovr-eq">= {wholeNumber(v, routeIntsOf(m))} (INT)</span>}
      <span className="rt-ovr-what">sent instead of {m.src} until released · never saved · PANIC releases it</span>
      <button type="button" className="rt-ovr-x" aria-label="Release OVERRIDE" data-help={OVR_RELEASE_HELP} onClick={() => releaseRouteOverride(m.id, 'by hand')}>✕ RELEASE</button>
      {dmx && sharers.length > 0 && <div className="rt-ovr-note">U{dmx.universe} · Ch {dmx.ch} is shared with {sharers.map((s) => s.src).join(', ')} — the higher level goes out, so this OVERRIDE cannot pull it lower</div>}
      {note && <div className="rt-ovr-note">{!n ? 'its address is no MIDI NOTE 0–127 · ch 1–16 — nothing is sent'
        : vel > 0 ? `plays NOTE ${n.note} (${noteName(n.note)}) · ch ${n.ch + 1} at velocity ${vel} until released`
          : `NOTE ${n.note} (${noteName(n.note)}) · ch ${n.ch + 1} is silent — a value of 0 plays no note`}</div>}
      {blackout && <div className="rt-ovr-note">BLACKOUT sends 0 over it for now — it comes back when BLACKOUT is released</div>}
    </div>
  );
}
