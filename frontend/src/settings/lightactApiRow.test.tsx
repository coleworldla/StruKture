/** Settings › TRANSPORT › the LightAct row: how LightAct's API stands, and the songs' timelines to confirm or pick. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useApp } from '@/store/app';
import { useLightactApi, useLightactReading } from '@/engine/lightactApiStore';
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

describe('LightAct\'s own time', () => {
  const time = () => box.querySelector<HTMLElement>('.la-api .la-api-time');
  afterEach(() => useLightactReading.setState({ reading: null }));
  it('of the song\'s timeline, beside StruKture\'s; not for a song without one, nor with LightAct gone', async () => {
    await act(async () => { useApp.setState({ activeSong: 0 }); useLightactReading.setState({ reading: { at: performance.now(), by: new Map([[2, { state: 'paused', time: 62.5 }]]) } }); });
    expect(time()!.textContent).toBe('Glass Harbor · LIGHTACT 1:02.50 · STRUKTURE 0:00.00 · 62.5 s ahead');
    await act(async () => useApp.setState({ activeSong: 3 }));
    expect(time()).toBeNull();
    await act(async () => { useApp.setState({ activeSong: 0 }); useLightactApi.setState({ state: 'down', reason: 'lost', project: null, timelines: [] }); });
    expect(time()).toBeNull();
  });
});

describe('▾ SONGS', () => {
  const row = (name: string) => [...box.querySelectorAll<HTMLElement>('.la-api-song')].find((e) => e.querySelector('.lbl')!.textContent === name)!;
  beforeEach(async () => { await click(button('▾ SONGS')); });

  it('a name LightAct cut at 31 characters: taken, and the words say how far it is the same', async () => {
    await act(async () => { useApp.setState((s) => ({ songs: s.songs.map((x) => (x.name === 'Night Signal' ? { ...x, name: 'Mara Vell & Juno Hale - Paper Moons (Extended)' } : x)) })); useLightactApi.setState((s) => ({ timelines: [...s.timelines, { id: 8, name: 'Mara Vell & Juno Hale - Paper M', duration: 60 }] })); });
    expect(row('Mara Vell & Juno Hale - Paper Moons (Extended)').textContent).toContain('#8 Mara Vell & Juno Hale - Paper M · same name, as far as LightAct keeps it');
  });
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
  describe('cue triggers on API', () => {
    const SECTIONS = [{ id: 31, timelineId: 2, name: 'Verse', start: 3, end: 8, cueX: 1, cueY: 2, cueZ: 3 }, { id: 34, timelineId: 5, name: 'House lights', start: 0, end: 9, cueX: 9, cueY: 0, cueZ: 0 }, { id: 37, timelineId: 2, name: 'No number', start: 9, end: 12, cueX: -1, cueY: -1, cueZ: -1 }];
    const song = (name: string) => [...box.querySelectorAll<HTMLElement>('.la-api-song')].find((e) => e.querySelector('.lbl')!.textContent === name)!;
    const act2 = (el: HTMLElement, label: string) => [...el.querySelectorAll<HTMLElement>('.st-act')].find((e) => e.textContent!.startsWith(label));
    const cues = () => box.querySelector<HTMLElement>('.la-cues')!;
    const pickIn = (sel: HTMLSelectElement, value: string) => act(async () => { sel.value = value; sel.dispatchEvent(new Event('change', { bubbles: true })); });
    beforeEach(async () => {
      await act(async () => { useLightactApi.setState({ sections: SECTIONS }); useSettings.getState().updateTransportApp('tapp_lightact', { songCues: { a: [{ id: 'c1', at: 3, cue: '1.2.3' }, { id: 'c2', at: 9, cue: '8.8.8' }] } }); });
      await click(half('API')); await click(button('▾ SONGS'));
    });

    it('each says which section it fires, or why none', async () => {
      expect(act2(song('Glass Harbor'), '▾ CUES')!.textContent).toBe('▾ CUES · 2');
      expect(act2(song('Changeover'), '▾ CUES')).toBeUndefined();
      await click(act2(song('Glass Harbor'), '▾ CUES'));
      expect(cues().textContent).toContain('→ Verse');
      expect(cues().textContent).toContain('no section has this cue number in Northline');
      expect(cues().textContent).not.toContain('/la/playctrl');
    });
    it('a section of the project can be picked: its cue number is taken', async () => {
      await click(act2(song('Glass Harbor'), '▾ CUES'));
      const sel = [...cues().querySelectorAll<HTMLSelectElement>('select')].at(-1)!;
      expect([...sel.options].map((o) => o.textContent)).toEqual(['section…', '1.2.3 · Verse', '9.0.0 · House lights (Low Tide Live)']);
      await pickIn(sel, '34');
      expect(la().songCues!.a[1]).toEqual({ id: 'c2', at: 9, cue: '9.0.0' });
      expect(cues().textContent).toContain('→ House lights · Low Tide Live');
    });
    it('in a LightAct project never saved none is fired', async () => {
      await act(async () => useLightactApi.setState({ project: { path: '', name: '' } }));
      await click(act2(song('Glass Harbor'), '▾ CUES'));
      expect(cues().textContent).not.toContain('→ Verse');
      expect(cues().textContent).toContain('save the project in LightAct first');
    });
    it('can be added and typed while LightAct is not there', async () => {
      await act(async () => useLightactApi.setState({ state: 'down', reason: 'closed', project: null, timelines: [], sections: [] }));
      expect(button('▴ SONGS')).toBeDefined();
      expect(song('Low Tide').querySelector('select')).toBeNull();
      await click(act2(song('Low Tide'), '▾ CUES'));
      await click(act2(cues(), '+ CUE TRIGGER'));
      expect(la().songCues!.b).toHaveLength(1);
      expect(cues().textContent).toContain('LightAct is not connected');
    });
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
