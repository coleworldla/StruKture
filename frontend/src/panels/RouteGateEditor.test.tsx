/**
 * BEAT GATES [0.42.0] — the GATE editor under a ROUTING row: a draft until APPLY (CANCEL and Esc never apply, Enter applies a
 * valid one), refused when the route's GATE changed elsewhere, every validation and source problem said in role=alert with
 * APPLY off, REPEAT hidden on ON·SECTION, AS DRAWN only for a NOTE· lane without REPEAT, SEND as text on MIDI NOTE and DMX
 * routes, the → sentence following EVERY and STARTING ON, the clamp, DMX-shared and bakers notes, DEFAULT vs REMOVE.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GATE_BAKERS_NOTE, GATE_STALE, RouteGateEditor } from './RouteGateEditor';
import { setMappings, type Mapping } from '@/engine/routing';
import { validateRouteGate, type RouteGate } from '@/engine/routeGate';
import { setGateViewForTest } from '@/engine/gateState';
import { gateRoute } from '@/test/gateTestKit';

let host: HTMLDivElement, root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  setMappings([]);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); setMappings([]); });

const render = (el: ReactNode) => { act(() => root.render(el)); return { rerender: (next: ReactNode) => act(() => root.render(next)) }; };
const byLabel = <T extends HTMLElement = HTMLInputElement>(name: string) => host.querySelector<T>(`[aria-label="${name}"]`);
const button = (text: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text) ?? null;
const alert = () => host.querySelector('[role="alert"]')?.textContent ?? null;
const dialog = () => host.querySelector<HTMLElement>('[role="dialog"]')!;
const typeIn = (el: HTMLInputElement, value: string) => act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
const choose = (el: HTMLSelectElement, value: string) => act(() => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('change', { bubbles: true })); });
const click = (el: HTMLElement | null) => act(() => { el!.click(); });
const key = (el: HTMLElement, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
const gate = (over: Record<string, unknown> = {}): RouteGate => {
  const r = validateRouteGate({ version: 1, enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream', ...over });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
};
const editor = (route: Mapping, apply = vi.fn((_g: RouteGate | null) => ({ changed: true })), cancel = vi.fn()) => {
  const view = render(<RouteGateEditor route={route} initial={route.gate} onApply={apply} onCancel={cancel} />);
  return { apply, cancel, view };
};

describe('GATE editor: a draft until APPLY', () => {
  it('APPLY applies, CANCEL and Esc never do, Enter applies a valid draft', () => {
    const { apply, cancel } = editor(gateRoute('a'));
    // a level source starts with REPEAT every beat, ½ beat, STREAM (newGateDraft)
    expect(byLabel('REPEAT')!.checked).toBe(true);
    click(button('1 BEAT'));
    expect(apply).not.toHaveBeenCalled();
    click(button('CANCEL'));
    key(dialog(), 'Escape');
    expect(cancel).toHaveBeenCalledTimes(2);
    expect(apply).not.toHaveBeenCalled();
    click(button('APPLY'));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0]).toEqual({ version: 1, enabled: true, length: { n: 1, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream' });
    expect(cancel).toHaveBeenCalledTimes(3);                                  // a change applied closes the editor
    key(dialog(), 'Enter');
    expect(apply).toHaveBeenCalledTimes(2);
    // Enter in a field types there: it does not apply
    key(byLabel('LENGTH')!, 'Enter');
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('a GATE changed elsewhere while the editor is open is refused with its sentence', () => {
    const route = gateRoute('a', { gate: gate() });
    const { apply, view } = editor(route);
    view.rerender(<RouteGateEditor route={{ ...route, gate: gate({ send: 'edges' }) }} initial={gate({ send: 'edges' })} onApply={apply} onCancel={() => {}} />);
    expect(alert()).toBe(GATE_STALE);
    expect(button('APPLY')!.disabled).toBe(true);
    click(button('APPLY'));
    key(dialog(), 'Enter');
    expect(apply).not.toHaveBeenCalled();
  });

  it('every validation and source problem is said in role=alert, and APPLY waits for it', () => {
    editor(gateRoute('a'));
    const apply = button('APPLY')!;
    expect(alert()).toBeNull();
    typeIn(byLabel('LENGTH')!, '');
    expect(alert()).toBe('GATE LENGTH is a number of beats or bars, or "drawn"');
    expect(apply.disabled).toBe(true);
    typeIn(byLabel('LENGTH')!, '0.01');
    expect(alert()).toBe('GATE LENGTH runs from 1/16 beat to 64 bars, in steps of 1/16 beat');
    typeIn(byLabel('LENGTH')!, '0.25');
    expect(alert()).toBeNull();
    typeIn(byLabel('EVERY')!, '0.3');
    expect(alert()).toBe('GATE REPEAT EVERY is ¼ beat to 64 beats in quarter beats, or 1 to 64 whole bars');
    typeIn(byLabel('EVERY')!, '2');
    typeIn(byLabel('STARTING ON')!, '3');                                     // offset 2 of a 2-beat REPEAT
    expect(alert()).toBe('GATE STARTING ON is a beat inside the REPEAT, in quarter beats');
    typeIn(byLabel('STARTING ON')!, '2');
    expect(alert()).toBeNull();
    expect(apply.disabled).toBe(false);
    // a level source with REPEAT off: nothing opens it
    click(byLabel('REPEAT'));
    expect(alert()).toBe('Nothing opens this GATE: AN·ENERGY has no beats or hits of its own — switch REPEAT on to open it every N beats or bars.');
    expect(apply.disabled).toBe(true);
    expect(host.querySelector('.rg-opens')!.textContent).toBe('nothing — AN·ENERGY has no beats or hits of its own; switch REPEAT on');
    // ENABLED off keeps the settings: a gate that does not play is not refused for its source
    click(byLabel('ENABLED'));
    expect(alert()).toBeNull();
    expect(apply.disabled).toBe(false);
  });

  it('AS DRAWN is for a NOTE· lane without REPEAT — with REPEAT it is refused', () => {
    editor(gateRoute('n', { src: 'NOTE·Lead', curve: 'sn:0' }));
    expect(button('AS DRAWN')!.getAttribute('aria-pressed')).toBe('true');   // a NOTE· lane's draft: each note as drawn
    expect(byLabel('REPEAT')!.checked).toBe(false);
    click(byLabel('REPEAT'));
    expect(button('AS DRAWN')).toBeNull();
    expect(alert()).toBe('AS DRAWN is each SIGNAL NOTE\'s own length — for a NOTE· lane with REPEAT off.');
    expect(button('APPLY')!.disabled).toBe(true);
    click(button('½ BEAT'));
    expect(alert()).toBeNull();
    // not on any other source
    act(() => root.unmount()); root = createRoot(host);
    editor(gateRoute('k', { src: 'AN·KICK', curve: 'kick' }));
    expect(button('AS DRAWN')).toBeNull();
  });

  it('a live pulse opens on its own (X7): OPENS names it, the draft starts on EDGES with REPEAT off, and the help says so', () => {
    const { apply } = editor(gateRoute('p', { src: 'ESS·ONSET', curve: 'ess:onset' }));
    const opens = host.querySelector<HTMLElement>('.rg-opens')!;
    expect(opens.textContent).toBe('each onset');
    expect(opens.getAttribute('data-help')).toContain('a live pulse — ESS·ONSET, ESS·BEAT, RT·onset, a plugin\'s hit or pulse lane — each time it rises past half');
    expect(byLabel('REPEAT')!.checked).toBe(false);
    expect(button('EDGES')!.getAttribute('aria-pressed')).toBe('true');
    expect(alert()).toBeNull();
    click(button('APPLY'));
    expect(apply.mock.calls[0][0]).toMatchObject({ repeat: null, send: 'edges' });
  });

  it('the onApply error (setRouteGate\'s refusal) stays in role=alert and the editor stays open', () => {
    const apply = vi.fn(() => ({ changed: false, error: 'Route no longer exists' }));
    const { cancel } = editor(gateRoute('a'), apply);
    click(button('APPLY'));
    expect(alert()).toBe('Route no longer exists');
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe('GATE editor: what it shows', () => {
  it('REPEAT is hidden on ON·SECTION (a REPEAT left from another source is not carried)', () => {
    const { apply } = editor(gateRoute('s', { src: 'ON·SECTION', curve: 'on:section', gate: gate({ length: { n: 1, unit: 'beat' }, send: 'edges' }) }));
    expect(byLabel('REPEAT')).toBeNull();
    expect(byLabel('EVERY')).toBeNull();
    expect(host.querySelector('.rg-opens')!.textContent).toBe('each section start');
    click(button('APPLY'));
    expect(apply.mock.calls[0][0]).toMatchObject({ repeat: null });
    act(() => root.unmount()); root = createRoot(host);
    editor(gateRoute('b', { src: 'ON·BEAT', curve: 'on:beat' }));
    expect(byLabel('REPEAT')).not.toBeNull();
  });

  it('SEND is STREAM / EDGES on OSC and MIDI CC, its own text on MIDI NOTE and DMX', () => {
    editor(gateRoute('o'));
    expect(button('STREAM')!.getAttribute('aria-pressed')).toBe('true');
    expect(button('EDGES')).not.toBeNull();
    act(() => root.unmount()); root = createRoot(host);
    editor(gateRoute('c', { kind: 'MIDI', addr: 'MIDI CC 3 · ch 1' }));
    expect(button('EDGES')).not.toBeNull();
    act(() => root.unmount()); root = createRoot(host);
    editor(gateRoute('n', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }));
    expect(button('STREAM')).toBeNull();
    expect(host.textContent).toContain('NOTES — note-on as it opens (velocity from the value; 0 plays nothing), note-off as it closes');
    act(() => root.unmount()); root = createRoot(host);
    editor(gateRoute('d', { kind: 'DMX', addr: 'Art-Net U1 · Ch 4' }));
    expect(button('EDGES')).toBeNull();
    expect(host.textContent).toContain('LEVEL — the value while open, 0 while closed, with the routes (25–66 ms)');
  });

  it('the → sentence follows EVERY and STARTING ON; a cut LENGTH says so', () => {
    const { apply } = editor(gateRoute('a'));
    const sentence = () => host.querySelector('.rg-sentence')!.textContent;
    expect(sentence()).toBe('→ every beat');
    typeIn(byLabel('EVERY')!, '2');
    expect(sentence()).toBe('→ every 2 beats — on the 1 and the 3');
    typeIn(byLabel('STARTING ON')!, '2');
    expect(sentence()).toBe('→ every 2 beats — on the 2 and the 4');
    choose(byLabel<HTMLSelectElement>('EVERY unit')!, 'bar');
    expect(sentence()).toBe('→ every 2 bars — bars 1, 3, 5 …, 1 beat in');
    typeIn(byLabel('STARTING ON')!, '1');
    choose(byLabel<HTMLSelectElement>('EVERY unit')!, 'beat');
    typeIn(byLabel('EVERY')!, '1');
    expect(host.querySelector('.rg-note')!.textContent).toBe(GATE_BAKERS_NOTE);   // nothing cut: the bakers' note alone
    click(button('2 BEATS'));
    expect([...host.querySelectorAll('.rg-note')].map((n) => n.textContent)).toContain('LENGTH 2 beats reaches the next opening — cut to 1 beat, so each close goes out right before the next opening (a note-off before the next note-on).');
    click(button('APPLY'));
    expect(apply.mock.calls[0][0]).toMatchObject({ length: { n: 2, unit: 'beat' } });   // saved as set: the cut is the compile's
  });

  it('LENGTH in BARS steps on quarter bars — the spinner never lands off the grid the labels read', () => {
    editor(gateRoute('a', { gate: gate({ length: { n: 1, unit: 'bar' }, repeat: { every: { n: 2, unit: 'bar' }, offsetBeats: 0 } }) }));
    const len = byLabel('LENGTH')!;
    expect([byLabel<HTMLSelectElement>('LENGTH unit')!.value, len.value]).toEqual(['bar', '1']);
    len.stepUp();
    expect(len.value).toBe('1.25');
    len.value = '1';
    len.stepDown(); len.stepDown();
    expect(len.value).toBe('0.5');
    // BEATS steps on sixteenths from 1/16, as GATE_LIMITS has them
    choose(byLabel<HTMLSelectElement>('LENGTH unit')!, 'beat');
    len.value = '1';
    len.stepUp();
    expect(len.value).toBe('1.0625');
  });

  it('ON·BAR with 2 BARS is cut to 1 bar, in bars', () => {
    editor(gateRoute('b', { src: 'ON·BAR', curve: 'on:bar' }));
    click(button('2 BARS'));
    expect(host.textContent).toContain('LENGTH 2 bars reaches the next opening — cut to 1 bar, so each close goes out right before the next opening');
  });

  it('a DMX channel another route shares gets its note; every editor has the bakers\' note', () => {
    const dmx = gateRoute('d', { kind: 'DMX', addr: 'Art-Net U1 · Ch 4' });
    setMappings([dmx, gateRoute('w', { src: 'KEY·Wash', curve: 'kf:wash', kind: 'DMX', addr: 'Art-Net U1 · Ch 4' }), gateRoute('x', { kind: 'DMX', addr: 'Art-Net U1 · Ch 5' })]);
    editor(dmx);
    expect(host.textContent).toContain('U1 · Ch 4 is shared with KEY·Wash — the higher level wins, so a closed gate cannot dark that channel.');
    expect(host.textContent).toContain(GATE_BAKERS_NOTE);
  });

  it('DEFAULT on a source with its own GATE, REMOVE on any other — both apply null — and neither without a GATE of its own', () => {
    const on = editor(gateRoute('b', { src: 'ON·BEAT', curve: 'on:beat', gate: gate({ send: 'edges' }) }));
    const def = button('DEFAULT')!;
    expect(def.getAttribute('data-help')).toBe('Back to this source\'s own GATE: every beat · ¼ beat · EDGES. One undo step.');
    expect(button('REMOVE')).toBeNull();
    click(def);
    expect(on.apply).toHaveBeenCalledWith(null);
    act(() => root.unmount()); root = createRoot(host);
    const lvl = editor(gateRoute('a', { gate: gate() }));
    expect(button('DEFAULT')).toBeNull();
    click(button('REMOVE'));
    expect(lvl.apply).toHaveBeenCalledWith(null);
    act(() => root.unmount()); root = createRoot(host);
    editor(gateRoute('c'));
    expect(button('REMOVE')).toBeNull();
    expect(button('DEFAULT')).toBeNull();
  });

  it('ENABLED off applies a disabled gate with its settings kept', () => {
    const { apply } = editor(gateRoute('a', { gate: gate() }));
    click(byLabel('ENABLED'));
    click(button('APPLY'));
    expect(apply.mock.calls[0][0]).toEqual({ version: 1, enabled: false, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream' });
  });

  it('the heading names the clock; Now reads the route\'s gate, four times a second', () => {
    const route = gateRoute('a', { gate: gate() });
    editor(route);
    expect(host.querySelector('.rt-response-heading')!.textContent).toBe('GATEon the song\'s BPM / BEAT GRID · 4/4 · live output only');
    expect(host.querySelector('.rg-now')!.textContent).toBe('Now: closed — between openings');
    setGateViewForTest('a', { open: true, value: 0.5, why: null });
    act(() => { vi.advanceTimersByTime(260); });
    expect(host.querySelector('.rg-now')!.textContent).toBe('Now: open');
    setGateViewForTest('a', null);
    act(() => root.unmount()); root = createRoot(host);
    editor(gateRoute('d', { src: 'DECK 2·LEVEL', curve: 'deck:2:level' }));
    expect(host.querySelector('.rt-response-heading span')!.textContent).toBe('on DECK 2\'s beat grid · with its AHEAD · live output only');
  });
});
