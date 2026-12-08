/**
 * BEAT GATES + LIVE OVERRIDE [0.42.0] on ROUTING's rows: the GATE chip's five states and its editor (one of RESPONSE, GATE,
 * DUPLICATE open at a time), the GATE state the frame loop writes (mapg_), the live value's OVERRIDE — double-click or
 * Enter, typed in the value grammar, dragged (a MIDI NOTE route plays it when the pointer lets go), released by ✕ RELEASE
 * or a second double-click, never on a route that is off — its right-click (the route menu, never WebView2's), the kind
 * select's MIDI NOTE and every MIDI destline, and Settings › MIDI's Output device line.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoutingPanel } from './Routing';
import { READOUT_HELP, READOUT_HELP_OFF } from './RouteOverride';
import { mappings, setMappings, type Mapping } from '@/engine/routing';
import { validateRouteGate, type RouteGate } from '@/engine/routeGate';
import { setGateViewForTest } from '@/engine/gateState';
import { gateFrame, routeOverrideOf, startGateEngine } from '@/engine/gateRuntime';
import { routeOverrides } from '@/engine/routeOverride';
import { resetNotesForTest, setNotePortForTest } from '@/engine/noteOut';
import { useRouteMenu } from '@/shell/routeMenuStore';
import { allSongData, setActiveSong, songDataFor } from '@/engine/state';
import { now, seekTo, setBuffer, useTransport } from '@/engine/clock';
import { startTick } from '@/engine/tick';
import { usePerform } from '@/engine/perform';
import { useMidi } from '@/engine/midi';
import { settingsRows, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { fakeMidiPort, gateAnalysis, gateRoute } from '@/test/gateTestKit';

const midiState = vi.hoisted(() => ({ started: true }));
vi.mock('@/engine/midi', async (orig) => ({ ...(await orig<typeof import('@/engine/midi')>()), midiStarted: () => midiState.started }));

let host: HTMLDivElement, root: Root;
const settings0 = useSettings.getState().set;
const gate = (over: Record<string, unknown> = {}): RouteGate => {
  const r = validateRouteGate({ version: 1, enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream', ...over });
  if (!r.ok) throw new Error(r.error);
  return r.gate;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('requestAnimationFrame', () => 1);
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  setFileStore(new MemoryFileStore());
  allSongData().clear(); useApp.setState({ songs: [], activeSong: 0, srcPick: null });
  useApp.getState().addSong({ id: 'rgo', name: 'RGO', dur: 30, bpm: 120, nEv: 0, source: '' });
  songDataFor('rgo').analysis = gateAnalysis(); setActiveSong('rgo'); setBuffer(null);
  useTransport.setState({ playing: false, dur: 30 }); seekTo(2);
  usePerform.setState({ blackout: false });
  useSettings.setState({ set: { ...settings0, midiOut: 'Desk', dests: [{ on: true, name: 'TouchDesigner', host: '127.0.0.1', port: '9000' }] } });
  useMidi.setState({ outputs: ['Desk'] });
  midiState.started = true;
  routeOverrides.clear(); resetNotesForTest();
  useRouteMenu.setState({ menu: null });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  routeOverrides.clear(); resetNotesForTest(); setMappings([]);
  useSettings.setState({ set: settings0 }); useMidi.setState({ outputs: [] });
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

function mount(rows: Mapping[]) {
  act(() => { setMappings(rows); root.render(<RoutingPanel />); });
}
const row = (id: string) => host.querySelector<HTMLElement>(`[data-route-id="${id}"]`)!;
const chip = (id: string) => row(id).querySelector<HTMLButtonElement>('.rt-gate-chip')!;
const readout = (id: string) => row(id).querySelector<HTMLElement>('.rt-response-readout')!;
const strip = (id: string) => host.querySelector<HTMLElement>(`[data-route-ovr="${id}"]`);
const stripInput = (id: string) => strip(id)!.querySelector<HTMLInputElement>('.rt-ovr-val')!;
const dialogs = () => [...host.querySelectorAll('[role="dialog"]')].map((d) => d.getAttribute('aria-label'));
const fire = (el: Element, type: string, init: MouseEventInit = {}) => { const e = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init }); act(() => { el.dispatchEvent(e); }); return e; };
const key = (el: Element, k: string, init: KeyboardEventInit = {}) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })); });
const typeIn = (el: HTMLInputElement, value: string) => act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('input', { bubbles: true })); });
const choose = (el: HTMLSelectElement, value: string) => act(() => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event('change', { bubbles: true })); });
/** one pass of the frame loop (startTick draws a frame at once) */
const frame = () => act(() => { startTick()(); });
const meterAt = (id: string) => {
  const meter = readout(id).querySelector<HTMLElement>('.rt-meter')!;
  vi.spyOn(meter, 'getBoundingClientRect').mockReturnValue({ left: 0, width: 100, top: 0, height: 6, right: 100, bottom: 6, x: 0, y: 0, toJSON: () => ({}) } as DOMRect);
  return meter;
};

describe('the GATE chip', () => {
  it('reads GATE · GATE ● · GATE ○ · GATE ◌ · GATE !', () => {
    mount([
      gateRoute('none'),
      gateRoute('own', { gate: gate() }),
      gateRoute('onbeat', { src: 'ON·BEAT', curve: 'on:beat' }),
      gateRoute('off', { gate: gate({ enabled: false }) }),
      gateRoute('warn', { kind: 'MIDI', addr: 'MIDI NOTE 40 · ch 10' }),
    ]);
    const look = (id: string) => [chip(id).textContent, chip(id).className, chip(id).getAttribute('data-help')];
    expect(look('none')).toEqual(['GATE', 'rt-gate-chip', expect.stringMatching(/^Open and close this route on the beat: what opens it, how long it stays open — a LENGTH in beats or bars that follows the tempo — and SEND STREAM or EDGES\. Closed it sends exactly 0\./)]);
    expect(look('own')).toEqual(['GATE ●', 'rt-gate-chip on', 'AN·ENERGY · GATE: every beat · ½ beat · STREAM. Click to edit LENGTH, REPEAT, STARTING ON and SEND.']);
    expect(look('onbeat')).toEqual(['GATE ○', 'rt-gate-chip dflt', 'ON·BEAT · GATE: every beat · ¼ beat · EDGES. Click to edit LENGTH, REPEAT, STARTING ON and SEND.']);
    expect(look('off')).toEqual(['GATE ◌', 'rt-gate-chip off', 'AN·ENERGY · GATE: every beat · ½ beat · STREAM — ENABLED is off, so the route plays as if it had none. Click to edit LENGTH, REPEAT, STARTING ON and SEND.']);
    expect(look('warn')).toEqual(['GATE !', 'rt-gate-chip warn', 'This GATE never opens — A MIDI NOTE route plays one note per GATE opening — AN·ENERGY has no beats or hits of its own: set a GATE with a REPEAT. Click to set one.']);
    expect(chip('none').getAttribute('data-help-title')).toBe('GATE');
  });

  it('opens and closes the GATE editor, and one of RESPONSE, GATE and DUPLICATE is open at a time', () => {
    mount([gateRoute('a'), gateRoute('b')]);
    const response = row('a').querySelector<HTMLButtonElement>('.rt-response-chip')!;
    const dup = row('a').querySelector<HTMLElement>('.rt-dup')!;
    act(() => response.click());
    expect(dialogs()).toEqual(['Route RESPONSE']);
    act(() => chip('a').click());
    expect(dialogs()).toEqual(['Route GATE']);
    expect(chip('a').getAttribute('aria-expanded')).toBe('true');
    act(() => dup.click());
    expect(dialogs()).toEqual(['Duplicate route']);
    expect(chip('a').getAttribute('aria-expanded')).toBe('false');
    act(() => chip('b').click());                                              // another row's GATE closes this one's DUPLICATE
    expect(dialogs()).toEqual(['Route GATE']);
    act(() => response.click());
    expect(dialogs()).toEqual(['Route RESPONSE']);
    act(() => chip('a').click());
    act(() => chip('a').click());
    expect(dialogs()).toEqual([]);
  });

  it('APPLY in the editor sets the route\'s GATE (one undo step, through setRouteGate)', () => {
    mount([gateRoute('a')]);
    act(() => chip('a').click());
    const apply = [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'APPLY')!;
    act(() => apply.click());
    expect(mappings()[0].gate).toEqual({ version: 1, enabled: true, length: { n: 0.5, unit: 'beat' }, repeat: { every: { n: 1, unit: 'beat' }, offsetBeats: 0 }, send: 'stream' });
    expect(dialogs()).toEqual([]);
    expect(chip('a').textContent).toBe('GATE ●');
  });
});

describe('the GATE state on the live value (mapg_)', () => {
  it('is there on a gated row only, and the frame loop writes it from the gate\'s view', () => {
    mount([gateRoute('g', { gate: gate() }), gateRoute('b', { src: 'ON·BEAT', curve: 'on:beat' }), gateRoute('u')]);
    expect(row('u').querySelector('.rt-gate-state')).toBeNull();
    const state = row('g').querySelector<HTMLElement>('.rt-gate-state')!;
    frame();
    expect([state.dataset.state, state.textContent]).toEqual(['closed', '○ next step']);
    expect(row('b').querySelector('.rt-gate-state')!.textContent).toBe('○ next beat');
    setGateViewForTest('g', { open: true, value: 0.5, why: null });
    frame();
    expect([state.dataset.state, state.textContent]).toEqual(['open', '● OPEN']);
    expect(row('g').querySelector('.rt-response-values')!.textContent).toBe('IN 0.500 → OUT 0.500');
    setGateViewForTest('g', { open: false, value: null, why: 'stopped' });
    frame();
    expect([state.dataset.state, state.textContent]).toEqual(['closed', '○ stopped']);
    expect(row('g').querySelector('.rt-response-values')!.textContent).toBe('IN 0.500 → OUT 0.000');
    setGateViewForTest('g', null);
  });
});

describe('LIVE OVERRIDE on the live value', () => {
  it('double-click overrides with the OUT before BLACKOUT: amber, the OVERRIDE tag, the strip — and the strip takes the keyboard', () => {
    mount([gateRoute('a')]);
    expect(readout('a').getAttribute('data-help')).toBe(READOUT_HELP);
    act(() => usePerform.setState({ blackout: true }));
    fire(readout('a'), 'dblclick');
    expect(routeOverrideOf('a')).toBe(0.5);                                    // N8: not BLACKOUT's 0
    expect(readout('a').classList.contains('ovr')).toBe(true);
    expect(readout('a').querySelector('.rt-ovr-tag')!.textContent).toBe('OVERRIDE');
    expect(readout('a').getAttribute('aria-label')).toBe('AN·ENERGY live value — double-click to release the OVERRIDE');
    expect(stripInput('a').value).toBe('0.500');
    expect(document.activeElement).toBe(stripInput('a'));
    expect(strip('a')!.textContent).toContain('sent instead of AN·ENERGY until released · never saved · PANIC releases it');
    expect(strip('a')!.textContent).toContain('BLACKOUT sends 0 over it for now — it comes back when BLACKOUT is released');
    act(() => usePerform.setState({ blackout: false }));
    expect(strip('a')!.textContent).not.toContain('BLACKOUT sends 0');
    fire(readout('a'), 'dblclick');                                            // a second double-click releases it
    expect(routeOverrideOf('a')).toBeNull();
    expect(strip('a')).toBeNull();
    expect(readout('a').classList.contains('ovr')).toBe(false);
  });

  it('Enter on the live value toggles it, as a double-click', () => {
    mount([gateRoute('a')]);
    key(readout('a'), 'Enter');
    expect(routeOverrideOf('a')).toBe(0.5);
    key(readout('a'), 'Enter');
    expect(routeOverrideOf('a')).toBeNull();
  });

  it('typed in the value grammar — 50%, +0.1, i, the arrows — and an invalid entry says why', () => {
    mount([gateRoute('a')]);
    fire(readout('a'), 'dblclick');
    const enter = (text: string) => { typeIn(stripInput('a'), text); key(stripInput('a'), 'Enter'); };
    enter('0.25');
    expect(routeOverrideOf('a')).toBe(0.25);
    enter('50%');
    expect(routeOverrideOf('a')).toBe(0.5);
    enter('+0.1');
    expect(routeOverrideOf('a')).toBe(0.6);
    enter('i');
    expect(routeOverrideOf('a')).toBe(0.4);
    expect(stripInput('a').value).toBe('0.400');
    key(stripInput('a'), 'ArrowUp');
    expect(routeOverrideOf('a')).toBe(0.41);
    key(stripInput('a'), 'ArrowDown', { shiftKey: true });
    expect(routeOverrideOf('a')).toBe(0.31);
    typeIn(stripInput('a'), 'loud');
    expect(stripInput('a').getAttribute('aria-invalid')).toBe('true');
    expect(stripInput('a').title).toMatch(/^a value takes a number 0–1/);
    key(stripInput('a'), 'Enter');
    expect(routeOverrideOf('a')).toBe(0.31);
    key(stripInput('a'), 'Escape');                                             // Esc: the text goes back, the OVERRIDE stays
    expect(stripInput('a').value).toBe('0.310');
    expect(stripInput('a').getAttribute('aria-invalid')).toBeNull();
    expect(routeOverrideOf('a')).toBe(0.31);
  });

  it('a drag along the meter sets it; an INT route snaps to 0 / 1', () => {
    mount([gateRoute('a'), gateRoute('i', { argType: 'i' })]);
    fire(readout('a'), 'dblclick');
    const meter = meterAt('a');
    fire(meter, 'pointerdown', { clientX: 10 });
    fire(meter, 'pointermove', { clientX: 12 });                              // within 3 px: not a drag yet
    expect(routeOverrideOf('a')).toBe(0.5);
    fire(meter, 'pointermove', { clientX: 75 });
    expect(routeOverrideOf('a')).toBe(0.75);
    fire(meter, 'pointerup', { clientX: 75 });
    fire(readout('i'), 'dblclick');
    expect(strip('i')!.textContent).toContain('= 1 (INT)');
    const im = meterAt('i');
    fire(im, 'pointerdown', { clientX: 90 });
    fire(im, 'pointermove', { clientX: 30 });
    expect(routeOverrideOf('i')).toBe(0);
    fire(im, 'pointermove', { clientX: 70 });
    expect(routeOverrideOf('i')).toBe(1);
    fire(im, 'pointerup');
  });

  it('a MIDI NOTE route shows the dragged value and plays it only as the pointer lets go', () => {
    const port = fakeMidiPort('Desk');
    setNotePortForTest(port);
    const stop = startGateEngine();
    try {
      mount([gateRoute('n', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' })]);
      fire(readout('n'), 'dblclick');
      expect(routeOverrideOf('n')).toBe(0);                                    // its gate is closed: 0, no note
      expect(strip('n')!.textContent).toContain('NOTE 36 (C1) · ch 10 is silent — a value of 0 plays no note');
      const meter = meterAt('n');
      fire(meter, 'pointerdown', { clientX: 10 });
      fire(meter, 'pointermove', { clientX: 75 });
      act(() => gateFrame(now(), performance.now()));
      expect(routeOverrideOf('n')).toBe(0);
      expect(stripInput('n').value).toBe('0.750');
      expect(strip('n')!.textContent).toContain('plays NOTE 36 (C1) · ch 10 at velocity 95 until released');
      expect(port.sent).toEqual([]);
      fire(meter, 'pointerup', { clientX: 75 });
      expect(routeOverrideOf('n')).toBe(0.75);
      act(() => gateFrame(now(), performance.now()));
      expect(port.sent).toEqual([[0x99, 36, 95]]);
      // the arrows step the text; Enter plays it
      key(stripInput('n'), 'ArrowDown', { shiftKey: true });
      expect(routeOverrideOf('n')).toBe(0.75);
      expect(stripInput('n').value).toBe('0.650');
      key(stripInput('n'), 'Enter');
      expect(routeOverrideOf('n')).toBe(0.65);
    } finally { stop(); }
  });

  it('✕ RELEASE releases it; a route that is off ignores the double-click', () => {
    mount([gateRoute('a'), gateRoute('off', { on: false })]);
    fire(readout('a'), 'dblclick');
    const x = strip('a')!.querySelector<HTMLButtonElement>('.rt-ovr-x')!;
    expect([x.textContent, x.getAttribute('aria-label')]).toEqual(['✕ RELEASE', 'Release OVERRIDE']);
    act(() => x.click());
    expect(routeOverrideOf('a')).toBeNull();
    expect(strip('a')).toBeNull();
    fire(readout('off'), 'dblclick');
    key(readout('off'), 'Enter');
    expect(routeOverrideOf('off')).toBeNull();
    expect(readout('off').getAttribute('data-help')).toBe(READOUT_HELP_OFF);
  });

  it('a DMX channel another route shares is said under the strip', () => {
    mount([gateRoute('d', { kind: 'DMX', addr: 'Art-Net U1 · Ch 12' }), gateRoute('w', { src: 'KEY·Wash', curve: 'kf:wash', kind: 'DMX', addr: 'Art-Net U1 · Ch 12' })]);
    fire(readout('d'), 'dblclick');
    expect(strip('d')!.textContent).toContain('= 128');
    expect(strip('d')!.textContent).toContain('U1 · Ch 12 is shared with KEY·Wash — the higher level goes out, so this OVERRIDE cannot pull it lower');
  });

  it('right-click opens the route menu with the row\'s source and its id — never WebView2\'s own menu', () => {
    mount([gateRoute('a')]);
    const e = fire(readout('a'), 'contextmenu', { clientX: 40, clientY: 50 });
    expect(e.defaultPrevented).toBe(true);
    expect(useRouteMenu.getState().menu).toEqual({ x: 40, y: 50, from: 'ROUTING', routeId: 'a', pick: 0, sources: [{ v: 'energy', name: 'AN·ENERGY', color: '#ff4d8f', group: 'analysis' }] });
    // a source no longer listed keeps the row's own name
    useRouteMenu.setState({ menu: null });
    mount([gateRoute('g', { src: 'KEY·gone', curve: 'kf:gone', color: '#123456' })]);
    fire(readout('g'), 'contextmenu');
    expect(useRouteMenu.getState().menu!.sources).toEqual([{ v: 'kf:gone', name: 'KEY·gone', color: '#123456', group: '' }]);
  });
});

describe('the kind select and the MIDI destline', () => {
  it('MIDI NOTE writes MIDI NOTE 36 · ch 10, and MIDI CC goes back to a CC on its channel', () => {
    mount([gateRoute('a')]);
    const kind = row('a').querySelector<HTMLSelectElement>('select.rt-kind')!;
    expect([...kind.options].map((o) => o.value)).toEqual(['OSC', 'MIDI CC', 'MIDI NOTE', 'DMX']);
    expect(kind.getAttribute('data-help')).toBe('How this route leaves: OSC, MIDI CC (a controller value 0–127 at every send), MIDI NOTE (one note per GATE opening, velocity from the value) or DMX (an Art-Net channel).');
    choose(kind, 'MIDI NOTE');
    expect(mappings()[0]).toMatchObject({ kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' });
    expect(row('a').querySelector<HTMLSelectElement>('select.rt-kind')!.value).toBe('MIDI NOTE');
    expect(row('a').querySelector('.rt-auto')!.getAttribute('title')).toBe('auto-name: its own note while no other route takes it, else the next free MIDI NOTE from 36 on its channel');
    choose(row('a').querySelector<HTMLSelectElement>('select.rt-kind')!, 'MIDI CC');
    expect(mappings()[0]).toMatchObject({ kind: 'MIDI', addr: 'MIDI CC 1 · ch 10' });
    expect(row('a').querySelector<HTMLSelectElement>('select.rt-kind')!.value).toBe('MIDI CC');
  });

  it('says where every MIDI route goes, and why nothing goes', () => {
    const dest = (id: string) => row(id).querySelector('.rt-destline .rt-dest')!;
    const look = (id: string) => [dest(id).textContent, dest(id).classList.contains('warn')];
    const rows = [
      gateRoute('cc', { kind: 'MIDI', addr: 'MIDI CC 5 · ch 1' }),
      gateRoute('ccbad', { kind: 'MIDI', addr: 'MIDI 5' }),
      gateRoute('note', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 10' }),
      gateRoute('notebad', { src: 'AN·KICK', curve: 'kick', kind: 'MIDI', addr: 'MIDI NOTE 200 · ch 10' }),
      gateRoute('needs', { kind: 'MIDI', addr: 'MIDI NOTE 38 · ch 10' }),
    ];
    mount(rows);
    expect(look('cc')).toEqual(['→ Desk', false]);
    expect(look('ccbad')).toEqual(['→ no CC in this address — nothing is sent', true]);
    expect(look('note')).toEqual(['→ C1 (36) · ch 10 · Desk', false]);
    expect(look('notebad')).toEqual(['→ MIDI NOTE — address not understood', true]);
    expect(look('needs')).toEqual(['→ needs a GATE — a MIDI NOTE route plays one note per GATE opening', true]);
    act(() => useMidi.setState({ outputs: ['Synth'] }));
    expect(look('cc')).toEqual(['→ Synth — Desk is not connected', true]);
    expect(look('note')).toEqual(['→ Desk is not connected — no note is sent', true]);
    act(() => useSettings.setState((s) => ({ set: { ...s.set, midiOut: 'None' } })));
    expect(look('cc')).toEqual(['→ the first MIDI output (Synth) — Settings › MIDI › Output device is None', true]);
    expect(look('note')).toEqual(['→ MIDI output is None — no note is sent (Settings › MIDI)', true]);
    act(() => useMidi.setState({ outputs: [] }));
    expect(look('cc')).toEqual(['→ the first MIDI output (none connected) — Settings › MIDI › Output device is None', true]);
    act(() => useSettings.setState((s) => ({ set: { ...s.set, midiOut: '' } })));
    expect(look('note')).toEqual(['→ MIDI output is None — no note is sent (Settings › MIDI)', true]);
    act(() => useSettings.setState((s) => ({ set: { ...s.set, midiOut: 'Ghost' } })));
    expect(look('cc')).toEqual(['→ no MIDI output — Ghost is not connected', true]);
    // (Web MIDI not asked for yet: no port is listed, and that is not a fault — a CC route may be sending all the while,
    // through ROUTING's own MIDI access, so its row never says MIDI is still to start)
    midiState.started = false;
    mount(rows.map((r) => ({ ...r })));
    expect(look('cc')).toEqual(['→ Ghost · its port is checked once MIDI starts', false]);
    // (the gate engine opens Web MIDI ahead of a NOTE route's first note: the row never waits on a note to come)
    expect(look('note')).toEqual(['→ Ghost · MIDI opens ahead of the first note', false]);
    // a NOTE route nothing opens plays no note: it says so at once
    expect(look('needs')).toEqual(['→ needs a GATE — a MIDI NOTE route plays one note per GATE opening', true]);
    // Output device None: the CC goes to the first port (R9) and the row says so before MIDI starts too
    act(() => useSettings.setState((s) => ({ set: { ...s.set, midiOut: 'None' } })));
    expect(look('cc')).toEqual(['→ the first MIDI output — Settings › MIDI › Output device is None', true]);
  });

  it('Settings › MIDI › Output device says what a CC route and a MIDI NOTE route do with None', () => {
    const out = settingsRows('midi', useSettings.getState()).find((r) => 'label' in r && r.label === 'Output device') as { desc?: string } | undefined;
    expect(out?.desc).toBe('ROUTING\'s MIDI routes are sent here — CC routes go to the first port while this is None; MIDI NOTE routes send nothing then');
  });
});
