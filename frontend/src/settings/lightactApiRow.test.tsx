/** Settings › TRANSPORT › the LightAct row: how LightAct's API stands, and the songs' timelines to confirm or pick. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useApp } from '@/store/app';
import { useLightactApi } from '@/engine/lightactApiStore';
import { defaultSettings, useSettings } from './settings';
import { SettingsOverlay } from './SettingsOverlay';

let root: Root; let box: HTMLDivElement;
const line = () => box.querySelector<HTMLElement>('.la-api .la-api-text');
const button = (label: string) => [...box.querySelectorAll<HTMLElement>('.la-api .st-act')].find((e) => e.textContent === label);
const la = () => useSettings.getState().set.transportApps.find((a) => a.id === 'tapp_lightact')!;
const click = (el?: HTMLElement) => act(async () => { el!.click(); });
const LINK = { state: 'connected' as const, reason: '', detail: '', stalled: false, revision: 1, project: { path: 'C:/Shows/Northline.la', name: 'Northline' }, sections: [], own: [],
  timelines: [{ id: 2, name: 'Glass Harbor', duration: 200 }, { id: 5, name: 'Low Tide Live', duration: 90 }, { id: 6, name: 'Paper Moons', duration: 90 }, { id: 7, name: 'PAPER MOONS', duration: 90 }] };

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  useSettings.setState({ set: defaultSettings() });
  useApp.setState({ songs: [{ id: 'a', name: 'Glass Harbor' }, { id: 'b', name: 'Low Tide' }, { id: 'c', name: 'Paper Moons' }, { id: 'd', name: 'Night Signal' }, { id: 'f', name: 'Changeover', filler: { loopBars: 4 } }] as never });
  useLightactApi.setState(LINK);
  useSettings.getState().updateTransportApp('tapp_lightact', { on: true, host: '127.0.0.1' });
  box = document.createElement('div'); document.body.append(box); root = createRoot(box);
  await act(async () => { root.render(<SettingsOverlay />); useApp.getState().openSettings(true); });
  await click([...box.querySelectorAll<HTMLElement>('.st-tab')].find((t) => t.textContent === 'TRANSPORT'));
});
afterEach(async () => {
  await act(async () => { useApp.getState().openSettings(false); root.unmount(); });
  box.remove(); useApp.setState({ songs: [] });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
});

describe('the LightAct row\'s API line', () => {
  it('says the project and how many songs have a timeline; only that row has it', () => {
    expect(box.querySelectorAll('.la-api')).toHaveLength(1);
    expect(line()!.textContent).toBe('LIGHTACT API · connected · Northline · 1 of 4 songs have a timeline · 1 to confirm · 1 with several · 1 with none');
  });
  it('is not there while the row is off', async () => {
    await act(async () => useSettings.getState().updateTransportApp('tapp_lightact', { on: false }));
    expect(box.querySelector('.la-api')).toBeNull();
  });
  it('another computer\'s row says why it cannot, with nothing to press', async () => {
    await act(async () => useSettings.getState().updateTransportApp('tapp_lightact', { host: '10.0.1.50' }));
    expect(line()!.textContent).toContain('only on its own computer');
    expect(box.querySelectorAll('.la-api .st-act')).toHaveLength(0);
  });
  it('not connected: where the switch is, and TRY NOW', async () => {
    await act(async () => useLightactApi.setState({ state: 'down', reason: 'closed', project: null, timelines: [] }));
    expect(line()!.textContent).toContain('Enable REST & WebUI');
    expect(button('TRY NOW')!.dataset.help).toMatch(/\.$/);
    expect(button('▾ SONGS')).toBeUndefined();
  });
});

describe('▾ SONGS', () => {
  const row = (name: string) => [...box.querySelectorAll<HTMLElement>('.la-api-song')].find((e) => e.querySelector('.lbl')!.textContent === name)!;
  beforeEach(async () => { await click(button('▾ SONGS')); });

  it('lists every song but the fillers, what it has, and every timeline to pick from', () => {
    expect([...box.querySelectorAll('.la-api-song .lbl')].map((e) => e.textContent)).toEqual(['Glass Harbor', 'Low Tide', 'Paper Moons', 'Night Signal']);
    expect(row('Glass Harbor').textContent).toContain('same name');
    expect(row('Low Tide').textContent).toContain('is it Low Tide Live?');
    expect(row('Paper Moons').textContent).toContain('2 timelines of this name');
    expect(row('Night Signal').textContent).toContain('no timeline of this name');
    expect([...row('Night Signal').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['by name', '#2 Glass Harbor', '#5 Low Tide Live', '#6 Paper Moons', '#7 PAPER MOONS']);
  });
  it('CONFIRM takes the offered timeline, by name gives it back', async () => {
    await click([...row('Low Tide').querySelectorAll<HTMLElement>('.st-act')].find((e) => e.textContent === 'CONFIRM'));
    expect(la().songTimelines).toEqual({ b: { 'c:/shows/northline.la': { id: 5, name: 'Low Tide Live' } } });
    expect(line()!.textContent).toContain('2 of 4 songs have a timeline');
    const sel = row('Low Tide').querySelector('select')!;
    expect(sel.value).toBe('5');
    await act(async () => { sel.value = ''; sel.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(la().songTimelines).toEqual({});
  });
  it('a pick whose timeline is gone says so', async () => {
    await act(async () => useSettings.getState().updateTransportApp('tapp_lightact', { songTimelines: { d: { 'c:/shows/northline.la': { id: 99, name: 'Night v2' } } } }));
    expect(row('Night Signal').textContent).toContain('Night v2, picked before, is not in this project');
    await click([...row('Night Signal').querySelectorAll<HTMLElement>('.st-act')].find((e) => e.textContent === 'FORGET'));
    expect(la().songTimelines).toEqual({});
    expect(row('Night Signal').textContent).not.toContain('Night v2');
  });
});

describe('OSC or API', () => {
  const half = (label: string) => [...box.querySelectorAll<HTMLElement>('.la-api .la-api-via > div')].find((e) => e.textContent === label)!;
  const expand = () => click([...box.querySelectorAll<HTMLElement>('.st-tapp')].find((r) => r.querySelector('.la-api'))!.querySelector<HTMLElement>('.st-dest .st-act')!);
  const shown = () => [...box.querySelectorAll<HTMLElement>('.st-tapp-addrs .lbl')].map((e) => e.textContent);

  it('is OSC until API is pressed; the row then says so, and goes back', async () => {
    expect([half('OSC').className, half('API').className]).toEqual(['on', '']);
    await click(half('API'));
    expect(la().via).toBe('api');
    expect([half('OSC').className, half('API').className]).toEqual(['', 'on']);
    await click(half('OSC'));
    expect(la().via).toBeUndefined();
  });
  it('API cannot be chosen while the host is another computer, and its hover says why', async () => {
    await act(async () => useSettings.getState().updateTransportApp('tapp_lightact', { host: '10.0.1.50' }));
    expect(half('API').getAttribute('aria-disabled')).toBe('true');
    expect(half('API').dataset.helpDisabled).toContain('127.0.0.1');
    await click(half('API'));
    expect(la().via).toBeUndefined();
  });
  it('a row on API whose host becomes another computer sends nothing, says so, and can go back to OSC', async () => {
    await click(half('API'));
    await act(async () => useSettings.getState().updateTransportApp('tapp_lightact', { host: '10.0.1.50' }));
    expect(line()!.textContent).toContain('nothing is sent');
    expect(la().via).toBe('api');
    await click(half('OSC'));
    expect(la().via).toBeUndefined();
  });
  it('on API and not connected: nothing goes to LightAct, and switching is the user\'s', async () => {
    await click(half('API'));
    await act(async () => useLightactApi.setState({ state: 'down', reason: 'lost', project: null, timelines: [] }));
    expect(line()!.textContent).toBe('LIGHTACT API · not connected · nothing goes to LightAct until it is, or you switch this row to OSC · LightAct closed the connection — trying again');
    expect(la().via).toBe('api');
  });
  it('on API a LightAct project that was never saved is no good', async () => {
    await click(half('API'));
    await act(async () => useLightactApi.setState({ project: { path: '', name: '' } }));
    expect(line()!.textContent).toContain('save it in LightAct');
  });
  it('on API with TC CHASE on the line says that nothing is sent', async () => {
    await click(half('API'));
    await act(async () => useSettings.getState().updateTransportApp('tapp_lightact', { chase: true }));
    expect(line()!.textContent).toContain('TC CHASE is on: nothing is sent');
  });
  it('the OSC settings fold away on API, and come back with what was typed', async () => {
    await expand();
    expect(shown()).toContain('PER-SONG'); expect(shown()).toContain('PLAY'); expect(shown()).toContain('FILLER CUES');
    await click(half('API'));
    expect(shown()).toEqual(['TC CHASE']);
    await click(half('OSC'));
    expect(shown()).toContain('PLAY');
  });
  it('on API the fillers are listed too: one without a timeline is no fault', async () => {
    await click(half('API')); await click(button('▾ SONGS'));
    expect([...box.querySelectorAll('.la-api-song .lbl')].map((e) => e.textContent)).toEqual(['Glass Harbor', 'Low Tide', 'Paper Moons', 'Night Signal', 'Changeover']);
    const last = [...box.querySelectorAll<HTMLElement>('.la-api-song')].at(-1)!;
    expect(last.textContent).toContain('nothing plays in LightAct for it');
    await act(async () => { const sel = last.querySelector('select')!; sel.value = '6'; sel.dispatchEvent(new Event('change', { bubbles: true })); });
    expect(la().songTimelines).toEqual({ f: { 'c:/shows/northline.la': { id: 6, name: 'Paper Moons' } } });
  });
});
