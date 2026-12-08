import { useState } from 'react';
import { duplicatePlan, duplicateRoute, MAX_ROUTE_COPIES, useRouting } from '@/engine/routing';
import { useSettings } from '@/settings/settings';
import { artnetUniverseCount } from '@/engine/artnet';
import './routeResponse.css';

/**
 * ⧉ under a ROUTING row: copy a route to more fixtures. COPIES = how many; for DMX, EVERY = the channel step
 * (the fixture footprint) — the preview says where each copy lands before DUPLICATE makes them.
 */
export function RouteDuplicateEditor({ routeId, onDone }: { routeId: string; onDone: () => void }) {
  const route = useRouting((s) => s.mappings.find((m) => m.id === routeId));
  const all = useRouting((s) => s.mappings);
  const universes = artnetUniverseCount({ dmxUniverses: useSettings((s) => s.set.dmxUniverses) });
  const [copies, setCopies] = useState('1');
  const [step, setStep] = useState('1');
  if (!route) return null;
  const n = Number(copies);
  const s = Number(step);
  const dmx = route.kind === 'DMX';
  const ok = Number.isInteger(n) && n >= 1 && n <= MAX_ROUTE_COPIES && (!dmx || (Number.isInteger(s) && s >= 1 && s <= 512));
  const plan = ok ? duplicatePlan(route, n, s, all, universes) : null;
  const span = plan ? (plan.addrs.length === 1 ? plan.addrs[0] : `${plan.addrs[0]} … ${plan.addrs[plan.addrs.length - 1]}`) : '';
  const run = () => { if (ok) { duplicateRoute(routeId, n, s); onDone(); } };
  return (
    <div role="dialog" aria-label="Duplicate route" className="rt-response-editor rt-dup-editor"
      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); onDone(); } if (e.key === 'Enter') { e.preventDefault(); run(); } }}>
      <div className="rt-response-heading"><b>DUPLICATE</b><span>{route.src} → {route.addr}{dmx ? ' · copies for more fixtures: EVERY is the fixture\'s channel footprint' : route.kind === 'MIDI' ? ' · each copy takes the next free CC' : ' · each copy keeps the address — change its target or source after'}</span></div>
      <div className="rt-response-body">
        <div className="rt-response-fields">
          <div className="rr-numbers">
            <label>COPIES<input aria-label="COPIES" type="number" min="1" max={MAX_ROUTE_COPIES} step="1" value={copies} autoFocus onChange={(e) => setCopies(e.target.value)} /></label>
            {dmx && <label>EVERY · CHANNELS<input aria-label="EVERY CHANNELS" type="number" min="1" max="512" step="1" value={step} onChange={(e) => setStep(e.target.value)} /></label>}
          </div>
          <div className="rt-dup-preview">{plan ? `→ ${span}` : dmx ? `copies 1–${MAX_ROUTE_COPIES}, every 1–512 channels` : `copies 1–${MAX_ROUTE_COPIES}`}</div>
        </div>
      </div>
      {plan && plan.clashes > 0 && <p>{plan.clashes} cop{plan.clashes === 1 ? 'y lands' : 'ies land'} on a channel another DMX route already uses — the higher level is sent there.</p>}
      {plan && plan.beyond > 0 && <p>{plan.beyond} cop{plan.beyond === 1 ? 'y lands' : 'ies land'} above U{universes} — not sent until Settings › OSC & NETWORK › ART-NET DMX OUT › Universes is raised.</p>}
      <div className="rt-response-actions"><span /><button onClick={onDone}>CANCEL</button><button className="rr-apply" disabled={!ok} onClick={run}>DUPLICATE ×{ok ? n : '?'}</button></div>
    </div>
  );
}
