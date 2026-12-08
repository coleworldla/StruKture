/**
 * The route menu [0.42.0] (D10): each kind's item makes that route at the address it names, ALREADY ROUTED rows flash
 * their route, OVERRIDE / RELEASE OVERRIDE only on ROUTING's readout (routeId), the chips pick among several sources, Esc
 * (the app's keyboard chain), a click, a right press and a right-click outside close it, and every control in it says
 * what it does.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/engine/mcpView', () => ({ showInApp: vi.fn(async () => ({ opened: [], focused: [], notes: [] })) }));

import { RouteFromValueMenu } from './RouteFromValueMenu';
import { closeRouteMenu, openRouteMenuAt, useRouteMenu } from './routeMenuStore';
import { useKeyboard } from './useKeyboard';
import { auditHoverHelp } from './hoverHelpContent';
import { mappings, setMappings, type Mapping, type RouteSource } from '@/engine/routing';
import { releaseRouteOverride, routeOverrideOf } from '@/engine/gateRuntime';
import { showInApp } from '@/engine/mcpView';
import { allSongData, setActiveSong } from '@/engine/state';
import { useApp, type Song } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { logEntries } from '@/log/log';

let host: HTMLDivElement;
let root: Root;

const song: Song = { id: 'song_a', name: 'Night Drive', dur: 10, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: 'C:\\Show\\Night Drive.wav', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } };
const src = (v: string, name: string, color = '#ff4d8f'): RouteSource => ({ v, name, color, group: 'test' });
const RT = src('rt:energy', 'RT·energy');
const route = (patch: Partial<Mapping>): Mapping => ({ id: 'r1', src: 'RT·energy', curve: 'rt:energy', color: '#fff', target: 'TouchDesigner', addr: '/strukture/TD/rt_energy', kind: 'OSC', on: true, songId: null, ...patch });

function Harness() {
  useKeyboard();
  return <RouteFromValueMenu />;
}
const menuEl = () => document.querySelector<HTMLElement>('.rtmenu');
const items = () => [...document.querySelectorAll<HTMLElement>('.rtmenu .item')];
const item = (text: string | RegExp): HTMLElement => {
  const found = items().find((i) => (typeof text === 'string' ? (i.textContent ?? '').includes(text) : text.test(i.textContent ?? '')));
  if (!found) throw new Error(`no item ${text} in the menu: ${items().map((i) => i.textContent).join(' | ')}`);
  return found;
};
const open = (sources: RouteSource[], from: Parameters<typeof openRouteMenuAt>[3] = 'REALTIME', opts?: Parameters<typeof openRouteMenuAt>[4]) => act(() => openRouteMenuAt(40, 60, sources, from, opts));
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const routes = (list: Mapping[]) => act(() => setMappings(list));
const fire = (el: Element, ev: Event) => { act(() => { el.dispatchEvent(ev); }); return ev; };

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  useSettings.getState().replace(defaultSettings());
  allSongData().clear();
  setActiveSong(null);
  useApp.setState({ songs: [song], activeSong: 0, kfMenu: null });
  setMappings([]);
  closeRouteMenu();
  vi.mocked(showInApp).mockClear();
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<Harness />));
});

afterEach(() => {
  act(() => { for (const m of mappings()) releaseRouteOverride(m.id, 'by hand'); });
  act(() => root.unmount());
  host.remove();
  closeRouteMenu();
  vi.unstubAllGlobals();
});

describe('the route menu', () => {
  it('names the source and where it came from, and offers the four kinds at their automatic addresses', () => {
    open([RT]);
    expect(menuEl()?.querySelector('.cap')?.textContent).toBe('ROUTE · RT·energy · from REALTIME');
    expect(items().map((i) => i.textContent)).toEqual([
      '→OSC · TouchDesigner · every song', '♪MIDI CC 1 · ch 1 · every song', '♪MIDI NOTE 36 · ch 10 · every beat', '▤DMX · Art-Net U1 · Ch 1 · every song',
    ]);
    expect(document.querySelector('.rtmenu .kfm-chip')).toBeNull();                 // one source: no chips
    expect(document.querySelector('.rtm-sec')).toBeNull();                          // nothing reads it yet
  });

  it('each item makes that kind of route at the address it named, closes, and ROUTING flashes it', () => {
    const made: [string, string, string | null | undefined][] = [];
    for (const [label, kind] of [['OSC ·', 'OSC'], ['MIDI CC', 'MIDI'], ['MIDI NOTE', 'MIDI'], ['DMX ·', 'DMX']] as const) {
      open([RT]);
      const text = item(label).textContent!;
      click(item(label));
      expect(useRouteMenu.getState().menu).toBeNull();
      const m = mappings().at(-1)!;
      expect(m.kind).toBe(kind);
      expect(text).toContain(m.kind === 'OSC' ? m.target : m.addr);
      expect(vi.mocked(showInApp)).toHaveBeenLastCalledWith({ route: m.id });
      expect(logEntries().at(-1)!.msg).toBe(`route added · RT·energy → ${m.addr} · every song (from REALTIME)`);
      made.push([m.kind, m.addr, m.songId]);
    }
    expect(made).toEqual([
      ['OSC', '/strukture/TD/rt_energy', null], ['MIDI', 'MIDI CC 1 · ch 1', null], ['MIDI', 'MIDI NOTE 36 · ch 10', null], ['DMX', 'Art-Net U1 · Ch 1', null],
    ]);
  });

  it('ALREADY ROUTED names the routes that read the source — another song\'s and an off one too — and a click flashes one', () => {
    act(() => setActiveSong('song_a'));
    routes([
      route({ id: 'r1' }),
      route({ id: 'r2', kind: 'MIDI', addr: 'MIDI CC 3 · ch 1', songId: 'song_b' }),
      route({ id: 'r3', kind: 'DMX', addr: 'Art-Net U1 · Ch 9', on: false }),
      route({ id: 'other', curve: 'rt:low', src: 'RT·low', addr: '/strukture/TD/rt_low' }),
    ]);
    open([RT]);
    expect(document.querySelector('.rtm-sec')?.textContent).toBe('ALREADY ROUTED · 3');
    expect(items().slice(0, 3).map((i) => i.textContent)).toEqual([
      '↗/strukture/TD/rt_energy (TouchDesigner)', '↗MIDI CC 3 · ch 1 (another song)', '↗Art-Net U1 · Ch 9 · off',
    ]);
    click(item('MIDI CC 3'));
    expect(vi.mocked(showInApp)).toHaveBeenLastCalledWith({ route: 'r2' });
    expect(useRouteMenu.getState().menu).toBeNull();
    expect(mappings()).toHaveLength(4);                                             // flashing makes nothing
  });

  it('past four, the rest are counted', () => {
    routes(Array.from({ length: 6 }, (_, k) => route({ id: `r${k}`, addr: `/a/${k}` })));
    open([RT]);
    expect(document.querySelector('.rtm-sec')?.textContent).toBe('ALREADY ROUTED · 6');
    expect(items().filter((i) => i.textContent!.startsWith('↗'))).toHaveLength(4);
    expect(document.querySelector('.rtm-more')?.textContent).toBe('… and 2 more in ROUTING');
  });

  it('OVERRIDE and RELEASE OVERRIDE only on ROUTING\'s readout (routeId); an off route cannot be overridden', () => {
    routes([route({ id: 'r1' })]);
    open([RT], 'REALTIME');
    expect(items().some((i) => /OVERRIDE/.test(i.textContent ?? ''))).toBe(false);
    open([RT], 'ROUTING', { routeId: 'r1' });
    click(item(/^◉OVERRIDE$/));
    expect(useRouteMenu.getState().menu).toBeNull();
    expect(routeOverrideOf('r1')).not.toBeNull();
    open([RT], 'ROUTING', { routeId: 'r1' });
    expect(items().some((i) => i.textContent === '◉OVERRIDE')).toBe(false);
    click(item('RELEASE OVERRIDE'));
    expect(routeOverrideOf('r1')).toBeNull();
    routes([route({ id: 'r1', on: false })]);
    open([RT], 'ROUTING', { routeId: 'r1' });
    const off = item(/^◉OVERRIDE$/);
    expect(off.classList.contains('off')).toBe(true);
    click(off);
    expect(routeOverrideOf('r1')).toBeNull();
    expect(useRouteMenu.getState().menu).not.toBeNull();                            // a greyed item does nothing
  });

  it('several sources show as chips — a deck\'s seven by their own names — and a chip picks the source the items use', () => {
    const deck = ['LOW', 'MID', 'HIGH', 'LEVEL', 'HIT', 'BEAT', 'BAR'].map((f) => src(`deck:2:${f.toLowerCase()}`, `DECK 2·${f}`));
    open(deck, 'DECK VIEWER', { pick: 3 });
    const chips = () => [...document.querySelectorAll<HTMLElement>('.rtmenu .kfm-chip')];
    expect(chips().map((c) => c.textContent)).toEqual(['LOW', 'MID', 'HIGH', 'LEVEL', 'HIT', 'BEAT', 'BAR']);
    expect(chips()[3].classList.contains('on')).toBe(true);
    expect(menuEl()?.querySelector('.cap')?.textContent).toBe('ROUTE · DECK 2·LEVEL · from DECK VIEWER');
    click(chips()[5]);
    expect(useRouteMenu.getState().menu?.pick).toBe(5);
    expect(menuEl()?.querySelector('.cap')?.textContent).toBe('ROUTE · DECK 2·BEAT · from DECK VIEWER');
    click(item('OSC ·'));
    expect(mappings().at(-1)).toMatchObject({ curve: 'deck:2:beat', src: 'DECK 2·BEAT', addr: '/strukture/TD/deck2_beat', songId: null });
    // two families keep their whole names
    open([src('on:beat', 'ON·BEAT'), src('phase:beat', 'PHASE·BEAT')]);
    expect(chips().map((c) => c.textContent)).toEqual(['ON·BEAT', 'PHASE·BEAT']);
  });

  it('Esc closes it first (the app\'s keyboard chain), before a KEYFRAMES dialog behind it', () => {
    open([RT]);
    useApp.setState({ kfMenu: { x: 0, y: 0, target: 'lane', trId: 'dim' } as never });
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    act(() => { document.body.dispatchEvent(esc); });
    expect(useRouteMenu.getState().menu).toBeNull();
    expect(useApp.getState().kfMenu).not.toBeNull();
    useApp.setState({ kfMenu: null });
  });

  it('a click, a right press and a right-click outside close it; a right-click on it is kept from WebView2', () => {
    open([RT]);
    const inside = fire(menuEl()!, new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(inside.defaultPrevented).toBe(true);
    expect(useRouteMenu.getState().menu).not.toBeNull();
    const ctx = fire(document.querySelector('.scrim.kfscrim')!, new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(ctx.defaultPrevented).toBe(true);
    expect(useRouteMenu.getState().menu).toBeNull();
    open([RT]);
    fire(document.querySelector('.scrim.kfscrim')!, new MouseEvent('pointerdown', { bubbles: true, cancelable: true, button: 2 }));
    expect(useRouteMenu.getState().menu).toBeNull();
    open([RT]);
    click(document.querySelector('.scrim.kfscrim')!);
    expect(useRouteMenu.getState().menu).toBeNull();
    expect(mappings()).toHaveLength(0);
  });

  it('every control in it says what it does', () => {
    act(() => setActiveSong('song_a'));
    routes([route({ id: 'r1' }), route({ id: 'r2', kind: 'MIDI', addr: 'MIDI CC 3 · ch 1', songId: 'song_b' })]);
    open([RT, src('rt:low', 'RT·low')], 'ROUTING', { routeId: 'r1' });
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    const helps = items().map((i) => i.getAttribute('data-help'));
    expect(helps).toContain('Open ROUTING and flash this route.');
    expect(helps).toContain('OVERRIDE this route at the OUT it shows now — never saved; released by double-click, ✕ RELEASE, PANIC.');
    expect(helps).toContain('Add an OSC route from RT·energy to TouchDesigner at its automatic address, for every song (a live source). It flashes in ROUTING.');
    expect([...document.querySelectorAll('.rtmenu .kfm-chip')].map((c) => c.getAttribute('data-help'))).toEqual(['Make the route from RT·energy.', 'Make the route from RT·low.']);
    // a song's own source, for that song only
    open([src('kf:dim', 'KEY·Dimmer')], 'KEYFRAMES');
    expect(items().map((i) => i.textContent)[0]).toBe('→OSC · TouchDesigner · this song only');
    expect(item('OSC ·').getAttribute('data-help')).toBe('Add an OSC route from KEY·Dimmer to TouchDesigner at its automatic address, for Night Drive only. It flashes in ROUTING.');
    expect(auditHoverHelp(host)).toEqual([]);
  });
});
