/**
 * BEAT GATES + LIVE OVERRIDE [0.42.0] end to end, across the parts that were built apart: ROUTING's live value opens the
 * route menu (its OVERRIDE / RELEASE OVERRIDE reach the row, a MIDI NOTE item makes a gated row), and with the real edge
 * engine in the frame loop the row's GATE state, its meter, get_route_values and the GATE editor's Now line all read the
 * same gate in the same frame, while an ON·BEAT EDGES route sends one 1 at each beat and one 0 at each close.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoutingPanel } from './Routing';
import { RouteFromValueMenu } from '@/shell/RouteFromValueMenu';
import { useRouteMenu } from '@/shell/routeMenuStore';
import { mappings, type Mapping } from '@/engine/routing';
import { compileGate, isMidiNoteAddr } from '@/engine/routeGate';
import { routeOverrideOf } from '@/engine/gateRuntime';
import { gateReport } from '@/engine/gateEdges';
import { handleMcpRequest } from '@/engine/mcp';
import { startTick } from '@/engine/tick';
import { now, play } from '@/engine/clock';
import { usePrefs } from '@/persist/prefs';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { logEntries } from '@/log/log';
import { beatSec, liveRig, oscTo, type LiveRig } from '@/test/gateEdgesKit';
import { gateRoute, wire } from '@/test/gateTestKit';

vi.mock('@/bridge/juce', async (orig) => ({ ...(await orig<typeof import('@/bridge/juce')>()), isNative: () => true, invoke: (await import('@/test/gateTestKit')).fakeInvoke }));

let host: HTMLDivElement, root: Root, L: LiveRig | null = null;
let pending: FrameRequestCallback | null = null;
let stopTick: (() => void) | null = null;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
  vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  setFileStore(new MemoryFileStore());
  usePrefs.setState({ mcpDev: false, mcpFollow: false });
  useRouteMenu.setState({ menu: null });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  stopTick?.(); stopTick = null; pending = null;
  act(() => root.unmount()); host.remove();
  L?.stop(); L = null;
  useRouteMenu.setState({ menu: null });
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

/** ROUTING and the route menu, as Workspace mounts them, over the live rig (the engine started as App.tsx starts it) */
function mount(routes: Mapping[]): void {
  L = liveRig(routes);
  act(() => root.render(<><RoutingPanel /><RouteFromValueMenu /></>));
}
const row = (id: string) => host.querySelector<HTMLElement>(`[data-route-id="${id}"]`)!;
const readout = (id: string) => row(id).querySelector<HTMLElement>('.rt-response-readout')!;
const menu = () => host.querySelector<HTMLElement>('.rtmenu');
const item = (name: string) => [...menu()!.querySelectorAll<HTMLElement>('.item')].find((i) => i.getAttribute('data-help-title') === name);
const rightClick = (el: Element) => { const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 40, clientY: 40 }); act(() => { el.dispatchEvent(e); }); return e; };
/** one frame of tick.ts, `ms` after the last */
const frame = (ms = 1000 / 60) => act(() => { L!.perf.step(ms); const cb = pending; pending = null; cb?.(performance.now()); });
const frameTo = (sec: number) => { for (let i = 0; i < 10000 && now() < sec - 1e-9; i++) frame(); };
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return JSON.parse(r.content[0].text);
};

describe('ROUTING\'s live value and the route menu', () => {
  it('a right-click opens the route menu on the row\'s source; OVERRIDE and RELEASE OVERRIDE reach the row', () => {
    mount([gateRoute('a')]);
    const e = rightClick(readout('a'));
    expect(e.defaultPrevented).toBe(true);
    expect(menu()!.querySelector('.cap')!.textContent).toBe('ROUTE · AN·ENERGY · from ROUTING');
    expect(menu()!.textContent).toContain('ALREADY ROUTED · 1');
    act(() => item('OVERRIDE')!.click());
    expect(menu()).toBeNull();
    // the OUT the row showed: AN·ENERGY 0.625, ungated
    expect(routeOverrideOf('a')).toBe(0.625);
    expect(readout('a').classList.contains('ovr')).toBe(true);
    expect(host.querySelector('[data-route-ovr="a"]')).not.toBeNull();
    rightClick(readout('a'));
    expect(item('OVERRIDE')).toBeUndefined();
    act(() => item('RELEASE OVERRIDE')!.click());
    expect(routeOverrideOf('a')).toBeNull();
    expect(readout('a').classList.contains('ovr')).toBe(false);
    expect(logEntries().filter((l) => l.src === 'routing').at(-1)!.msg).toMatch(/OVERRIDE released \(by hand\)$/);
  });

  it('its MIDI NOTE item makes a MIDI NOTE row with the editor\'s draft GATE, shown in ROUTING with its chip', () => {
    mount([gateRoute('a')]);
    rightClick(readout('a'));
    const note = [...menu()!.querySelectorAll<HTMLElement>('.item')].find((i) => i.getAttribute('data-help')?.startsWith('Add a MIDI NOTE route from AN·ENERGY'))!;
    act(() => note.click());
    const made = mappings().find((m) => m.id !== 'a')!;
    expect([made.kind, isMidiNoteAddr(made.addr)]).toEqual(['MIDI', true]);
    // AN·ENERGY has no beats of its own: the draft opens it every beat, ½ beat long
    expect(compileGate(made)).toMatchObject({ carries: 'notes', label: expect.stringMatching(/^every beat · ½ beat/) });
    expect(row(made.id).querySelector('.rt-gate-chip')!.textContent).toBe('GATE ●');
  });
});

describe('the edge engine, the row, get_route_values and the GATE editor read one gate', () => {
  it('ON·BEAT while the song plays: open on the beat, closed between with the next opening, one 1 and one 0 per beat', async () => {
    mount([gateRoute('beat', { src: 'ON·BEAT', curve: 'on:beat', addr: '/g/beat' })]);
    stopTick = startTick();
    play();
    const g = () => row('beat').querySelector<HTMLElement>('.rt-gate-state')!;
    const io = () => row('beat').querySelector<HTMLElement>('.rt-response-values')!.textContent;
    const mcpRow = async () => ((await call('get_route_values')).routes as { id: string; value: number | null; gate: { open: boolean; nextOpenInSec: number | null } }[]).find((r) => r.id === 'beat')!;

    // just past beat 2: open, at 1
    frameTo(beatSec(2) + 0.02);
    expect([g().dataset.state, g().textContent, io()]).toEqual(['open', '● OPEN', 'IN 1.000 → OUT 1.000']);
    let r = await mcpRow();
    expect([r.value, r.gate.open]).toEqual([1, true]);

    // between beats 2 and 3: closed, the next opening a beat on
    frameTo(beatSec(2) + 0.3);
    expect([g().dataset.state, g().textContent, io()]).toEqual(['closed', '○ next beat', 'IN 0.000 → OUT 0.000']);
    r = await mcpRow();
    expect([r.value, r.gate.open]).toEqual([0, false]);
    expect(r.gate.nextOpenInSec).toBeCloseTo(beatSec(3) - now(), 6);
    expect(gateReport('beat')!.nextOpenInSec).toBe(r.gate.nextOpenInSec);
    act(() => row('beat').querySelector<HTMLButtonElement>('.rt-gate-chip')!.click());
    const nowLine = [...host.querySelectorAll('[aria-label="Route GATE"] *')].map((el) => el.textContent ?? '').find((t) => t.startsWith('Now:'));
    expect(nowLine).toMatch(/^Now: closed — .+ · next opening in 0\.\d\d s$/);

    // on the wire: beats 1 and 2 — each one 1 as it opened and one 0 as it closed, nothing between
    expect(oscTo(wire.events, '/g/beat').map((p) => p.args)).toEqual([[{ f: 1 }], [{ f: 0 }], [{ f: 1 }], [{ f: 0 }]]);
  });
});
