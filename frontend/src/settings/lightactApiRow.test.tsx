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
