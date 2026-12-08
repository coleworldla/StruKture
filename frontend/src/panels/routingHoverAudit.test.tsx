/**
 * BEAT GATES + LIVE OVERRIDE [0.42.0]: every control ROUTING gained says what it does on hover — the GATE chip in each of its
 * states, the live value (on and off), the OVERRIDE tag and the GATE state on it, the kind select, the OVERRIDE strip and
 * every control of the GATE editor. auditHoverHelp (the audit run over every panel) finds nothing vague.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoutingPanel } from './Routing';
import { setMappings } from '@/engine/routing';
import { validateRouteGate, type RouteGate } from '@/engine/routeGate';
import { routeOverrides } from '@/engine/routeOverride';
import { setRouteOverride } from '@/engine/gateRuntime';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { useApp } from '@/store/app';
import { auditHoverHelp, resolveHoverHelp } from '@/shell/hoverHelpContent';
import { gateAnalysis, gateRoute } from '@/test/gateTestKit';

let host: HTMLDivElement, root: Root;
const gate = (over: Record<string, unknown> = {}): RouteGate => {
  const r = validateRouteGate({ version: 1, enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream', ...over });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, srcPick: null });
  useApp.getState().addSong({ id: 'rha', name: 'RHA', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('rha').analysis = gateAnalysis(); setActiveSong('rha');
  routeOverrides.clear();
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); routeOverrides.clear(); setMappings([]); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('ROUTING hover help [0.42.0]', () => {
  it('a gated, an ON·, an overridden, a MIDI NOTE, a DMX and an off row, with the GATE editor and the OVERRIDE strip open → nothing vague', () => {
    setMappings([
      gateRoute('gated', { gate: gate() }),
      gateRoute('on', { src: 'ON·BEAT', curve: 'on:beat' }),
      gateRoute('ovr'),
      gateRoute('note', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
      gateRoute('dmx', { kind: 'DMX', addr: 'Art-Net U1 · Ch 4', gate: gate({ enabled: false }) }),
      gateRoute('warn', { kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 10' }),
      gateRoute('off', { on: false }),
    ]);
    act(() => root.render(<div className="panel"><div className="ptitle">ROUTING</div><RoutingPanel /></div>));
    act(() => { setRouteOverride('ovr', 0.5); });
    act(() => { host.querySelector<HTMLButtonElement>('[data-route-id="gated"] .rt-gate-chip')!.click(); });
    expect(host.querySelector('[role="dialog"][aria-label="Route GATE"]')).not.toBeNull();
    expect(host.querySelector('[data-route-ovr="ovr"]')).not.toBeNull();
    expect(host.querySelectorAll('.rt-gate-state').length).toBeGreaterThanOrEqual(4);
    expect(auditHoverHelp(host).map(({ help }) => `${help.title}: ${help.description}`)).toEqual([]);
  });

  it('the new controls carry their own words (the selector finds them), and the GATE editor\'s APPLY reads as the catalog says', () => {
    setMappings([gateRoute('a', { gate: gate() })]);
    act(() => root.render(<div className="panel"><div className="ptitle">ROUTING</div><RoutingPanel /></div>));
    act(() => { setRouteOverride('a', 0.25); });
    const help = (sel: string) => resolveHoverHelp(host.querySelector<HTMLElement>(sel)!)!;
    expect(help('.rt-gate-chip')).toMatchObject({ title: 'GATE', context: 'ROUTING' });
    expect(help('.rt-response-readout')).toMatchObject({ title: 'Live value', shortcut: 'Double-click · Enter · Right-click' });
    expect(help('.rt-ovr-tag').title).toBe('OVERRIDE');
    expect(help('.rt-gate-state').title).toBe('GATE state');
    expect(help('.rt-ovr-x')).toMatchObject({ title: 'Release OVERRIDE', description: expect.stringMatching(/^Release the OVERRIDE: the route follows its source again/) });
    expect(help('.rt-ovr-val').description).toMatch(/^The value this route sends while overridden, 0–1/);
    act(() => { host.querySelector<HTMLButtonElement>('.rt-gate-chip')!.click(); });
    const apply = [...host.querySelectorAll<HTMLButtonElement>('[aria-label="Route GATE"] button')].find((b) => b.textContent === 'APPLY')!;
    expect(resolveHoverHelp(apply)).toMatchObject({ context: 'Route GATE', description: 'Commit this GATE to the route — one undo step. It changes ROUTING\'s OSC, MIDI and DMX only.' });
    // without its own words, an APPLY in a GATE dialog reads the catalog's
    apply.removeAttribute('data-help');
    expect(resolveHoverHelp(apply)!.description).toBe('Commit this GATE to the route — one undo step. It changes ROUTING\'s OSC, MIDI and DMX only; baked lanes and exports play ungated.');
  });
});
