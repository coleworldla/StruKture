import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TimecodePanel } from './Timecode';
import { resetTcHealthForTest, useTcHealth, type TcOutHealth, type TcOutId } from '@/engine/tcHealth';
import type { TcDotState } from '@/engine/showChecks/types';
import { DEFAULT_ENGINES, outputEngineIndex, useTimecode } from '@/engine/timecode';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useLightactApi, useLightactReading } from '@/engine/lightactApiStore';
import { useSyncLock } from '@/engine/lightactSync';
import { useApp } from '@/store/app';
import { newProject } from '@/engine/project';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { auditHoverHelp, resolveHoverHelp } from '@/shell/hoverHelpContent';

/**
 * The TIMECODE panel [0.59.0]: a tile per stream — SHOW CLOCK, LTC / MTC / ART-NET OUT, each input in use — with its
 * switch, its settings under the tiles, and (0.40.0) the two dots of each output: IN SYNC and 100 % SPEED.
 */
let host: HTMLDivElement;
let root: Root;

const NAMES: Record<TcOutId, TcOutHealth['name']> = { ltc: 'LTC', mtc: 'MTC', artnet: 'ART-NET' };
function output(id: TcOutId, sync: TcDotState, speed: TcDotState, hidden = false): TcOutHealth {
  return {
    id, name: NAMES[id], hidden, on: sync !== 'off', clock: id === 'ltc' ? 'page' : 'generator',
    sync: { state: sync, label: `${sync} label`, help: `${NAMES[id]} is ${sync} — what IN SYNC found. It sees StruKture's side only.`, errMs: null, since: 0, rttMs: null, measured: 'model' },
    speed: { state: speed, label: `${speed} label`, help: `${NAMES[id]} runs ${speed} — what 100 % SPEED found.`, rate: 1 },
    realigns: [], reseeks: [], reason: '', lastRealign: '',
  };
}
function setDots(o: Partial<Record<TcOutId, TcOutHealth>>): void {
  useTcHealth.setState((s) => ({ outputs: { ...s.outputs, ...o }, rev: s.rev + 1, sampledAt: performance.now() }));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  resetTcHealthForTest();
  useSettings.setState({ set: { ...defaultSettings(), tcOutOn: true, mtcOut: 'Port A', anTcOut: true } });
  useTimecode.setState({ engines: DEFAULT_ENGINES(), out: null });
  setDots({ ltc: output('ltc', 'ok', 'ok'), mtc: output('mtc', 'steps', 'bad'), artnet: output('artnet', 'off', 'off') });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const dots = () => [...host.querySelectorAll<HTMLElement>('.tc-dot')];
const tile = (cls: string) => host.querySelector<HTMLElement>(`.tc-tile.tck-${cls}`)!;
const tiles = () => [...host.querySelectorAll<HTMLElement>('.tc-tile:not(.tck-add)')].map((t) => t.querySelector('.tc-tile-name')!.textContent);
const click = (el: Element) => act(() => { (el as HTMLElement).click(); });
const set = () => useSettings.getState().set;

describe('the LIGHTACT tile', () => {
  const LINK = { state: 'connected' as const, reason: '', detail: '', stalled: false, revision: 1, project: { path: 'C:/Shows/Northline.la', name: 'Northline' }, sections: [], own: [], timelines: [{ id: 2, name: 'Glass Harbor', duration: 200 }] };
  const row = (patch: object) => useSettings.getState().updateTransportApp('tapp_lightact', patch);
  beforeEach(() => {
    useApp.setState({ songs: [{ id: 'a', name: 'Glass Harbor', tcOffset: '01:00:00:00' }, { id: 'b', name: 'Night Signal' }] as never, activeSong: 0 });
    useLightactApi.setState(LINK);
    useLightactReading.setState({ reading: { at: performance.now(), by: new Map([[2, { state: 'paused', time: 62 }]]) } });
    row({ on: true, host: '127.0.0.1' });
  });
  afterEach(() => { useApp.setState({ songs: [], activeSong: 0 }); useLightactApi.setState({ ...LINK, state: 'off', project: null, timelines: [], revision: -1 }); useLightactReading.setState({ reading: null }); });

  it('shows LightAct\'s own time as the show clock counts, and how far it is from StruKture', () => {
    act(() => root.render(<TimecodePanel />));
    expect(tiles()).toEqual(['SHOW CLOCK', 'LTC OUT', 'MTC OUT', 'ART-NET OUT', 'LIGHTACT']);
    expect(tile('la').querySelector('.tc-digits')!.textContent).toBe('01:01:02:00');
    expect(tile('la').querySelector('.tc-where')!.textContent).toBe('Glass Harbor · 62.0 s ahead');
    expect(tile('la').querySelector('.tc-chip')!.textContent).toBe('PAUSED');
    click(tile('la'));
    expect(useApp.getState()).toMatchObject({ settingsOpen: true, stTab: 'transport' });
    act(() => useApp.getState().openSettings(false));
  });
  it('with STRUKTURE SYNC LOCK holding it: how the lock stands, and OUT OF STEP when it cannot', () => {
    act(() => { row({ via: 'api', syncLock: true }); useSyncLock.setState({ rows: { tapp_lightact: { phase: 'in', songId: 'a', off: 0.012, fixes: 0 } } }); root.render(<TimecodePanel />); });
    expect(tile('la').querySelector('.tc-where')!.textContent).toBe('Glass Harbor · IN STEP · 12 ms ahead');
    expect(tile('la').dataset.help).toContain('STRUKTURE SYNC LOCK is on');
    act(() => useSyncLock.setState({ rows: { tapp_lightact: { phase: 'lost', songId: 'a', off: 0.4, fixes: 3 } } }));
    expect(tile('la').querySelector('.tc-chip')!.textContent).toBe('OUT OF STEP');
    act(() => useSyncLock.setState({ rows: {} }));
  });
  it('a song without a timeline, LightAct not there: it says so; a row that is off or another computer\'s has no tile', () => {
    act(() => { useApp.setState({ activeSong: 1 }); root.render(<TimecodePanel />); });
    expect(tile('la').querySelector('.tc-digits')!.textContent).toBe('--:--:--:--');
    expect(tile('la').querySelector('.tc-where')!.textContent).toBe('Night Signal has no sure timeline in Northline');
    act(() => useLightactApi.setState({ stalled: true }));
    expect(tile('la').querySelector('.tc-chip')!.textContent).toBe('NOT ANSWERING');
    act(() => useLightactApi.setState({ state: 'down', stalled: false, reason: 'closed', project: null, timelines: [] }));
    expect(tile('la')).toBeNull();                                    // over OSC the show does not need it
    act(() => row({ via: 'api' }));
    expect(tile('la').querySelector('.tc-chip')!.textContent).toBe('NOT CONNECTED');
    act(() => row({ host: '10.0.1.50' }));
    expect(tile('la')).toBeNull();
    act(() => row({ host: '127.0.0.1', on: false }));
    expect(tile('la')).toBeNull();
  });
});

describe('TIMECODE tiles', () => {
  it('a new project: the show clock and the three outputs, no input until one is added', () => {
    act(() => root.render(<TimecodePanel />));
    expect(tiles()).toEqual(['SHOW CLOCK', 'LTC OUT', 'MTC OUT', 'ART-NET OUT']);
    expect(host.querySelector('.tc-tile.tck-add')!.textContent).toContain('+ ADD INPUT');
    expect(host.querySelector('.tc-tile.tck-add')!.textContent).toContain('StruKture runs on its own clock');
    // no engine rows: the slots are not the panel's business any more
    expect(host.querySelector('.tc-row')).toBeNull();
    expect(host.textContent).not.toContain('ENG 2');
  });

  it('each output says where it goes, and its chip its state', () => {
    act(() => root.render(<TimecodePanel />));
    expect(tile('mtc').querySelector('.tc-where')!.textContent).toBe('Port A');
    expect(tile('artnet').querySelector('.tc-where')!.textContent).toMatch(/:6454$/);
    // on, nothing sending yet (no host answers in a test): armed, never ON
    expect(tile('mtc').querySelector('.tc-chip')!.textContent).toBe('ARMED');
    expect(tile('clock').querySelector('.tc-chip')!.textContent).toBe('STOPPED');
  });

  it('a new project switches MTC off, and its tile still comes back to the port it used last', async () => {
    setFileStore(new MemoryFileStore());
    useSettings.setState((x) => ({ set: { ...x.set, mtcOut: 'Port B' } }));
    await newProject();
    expect(set().mtcOut).toBe('None');
    act(() => root.render(<TimecodePanel />));
    click(tile('mtc').querySelector('.mini-toggle')!);
    expect(set().mtcOut).toBe('Port B');
  });

  it('an output\'s switch is on its tile: MTC off keeps its port for the way back', () => {
    act(() => root.render(<TimecodePanel />));
    click(tile('mtc').querySelector('.mini-toggle')!);
    expect(set().mtcOut).toBe('None');
    expect(tile('mtc').querySelector('.tc-chip')!.textContent).toBe('OFF');
    expect(tile('mtc').querySelector('.tc-digits')!.textContent).toBe('--:--:--:--');
    click(tile('mtc').querySelector('.mini-toggle')!);
    expect(set().mtcOut).toBe('Port A');
    click(tile('artnet').querySelector('.mini-toggle')!);
    expect(set().anTcOut).toBe(false);
    click(tile('ltc').querySelector('.mini-toggle')!);
    expect(set().tcOutOn).toBe(false);
  });

  it('the show clock off: the outputs say NO CLOCK, and SWITCH ON brings the Generator back', () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en) => (en.src === 'Generator' ? { ...en, on: false } : en)) });
    act(() => root.render(<TimecodePanel />));
    expect(tile('clock').querySelector('.tc-chip')!.textContent).toBe('OFF');
    expect(tile('mtc').querySelector('.tc-chip')!.textContent).toBe('NO CLOCK');
    expect(tile('artnet').querySelector('.tc-chip')!.textContent).toBe('NO CLOCK');
    // the page's LTC plays from the transport: it needs no Generator
    expect(tile('ltc').querySelector('.tc-chip')!.textContent).toBe('ARMED');
    click([...tile('clock').querySelectorAll('.cbtn')].find((b) => b.textContent === 'SWITCH ON')!);
    expect(outputEngineIndex()).toBe(0);
    expect(tile('mtc').querySelector('.tc-chip')!.textContent).toBe('ARMED');
  });

  it('switching an output on switches the show clock on with it', () => {
    useSettings.setState({ set: { ...defaultSettings(), anTcOut: false, anHost: '127.0.0.1' } });
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((en) => (en.src === 'Generator' ? { ...en, on: false } : en)) });
    act(() => root.render(<TimecodePanel />));
    click(tile('artnet').querySelector('.mini-toggle')!);
    expect(set().anTcOut).toBe(true);
    expect(outputEngineIndex()).toBe(0);
  });

  it('+ ADD INPUT lists the sources, adds one as a tile with its settings open, and ✕ takes it away', () => {
    act(() => root.render(<TimecodePanel />));
    click(host.querySelector('.tc-tile.tck-add')!);
    const items = [...host.querySelectorAll<HTMLElement>('.tc-add-item')];
    expect(items.map((i) => i.textContent)).toEqual(['LTC (audio in)', 'MTC (MIDI device)', 'Art-Net', 'Pro DJ LinkBETA', 'StageLinQBETA', 'CANCEL']);
    click(items[0]);
    // the slot a new project keeps for LTC (ENG 3), switched on, not chasing
    expect(useTimecode.getState().engines[2]).toMatchObject({ on: true, src: 'LTC', follow: false });
    expect(tiles()).toEqual(['SHOW CLOCK', 'LTC OUT', 'MTC OUT', 'ART-NET OUT', 'LTC IN']);
    expect(tile('in').textContent).toContain('ENG 3');
    expect(host.querySelector('.tc-drawer')!.textContent).toContain('LTC input channel');
    // FOLLOW on the tile
    click([...tile('in').querySelectorAll('.tc-follow')].find((b) => b.textContent === 'FOLLOW')!);
    expect(useTimecode.getState().engines[2].follow).toBe(true);
    // each source once: LTC is no longer offered
    click(host.querySelector('.tc-tile.tck-add')!);
    expect([...host.querySelectorAll('.tc-add-item')].map((i) => i.textContent)).not.toContain('LTC (audio in)');
    click([...host.querySelectorAll('.tc-add-item')].find((i) => i.textContent === 'CANCEL')!);
    click(tile('in').querySelector('.tc-x')!);
    expect(useTimecode.getState().engines[2]).toMatchObject({ on: false, follow: false });
    expect(tiles()).toEqual(['SHOW CLOCK', 'LTC OUT', 'MTC OUT', 'ART-NET OUT']);
    expect(host.querySelector('.tc-drawer')).toBeNull();
  });

  it('a click on a tile opens its part of Settings › TIMECODE under the tiles, one at a time', () => {
    act(() => root.render(<TimecodePanel />));
    expect(host.querySelector('.tc-drawer')).toBeNull();
    click(tile('ltc'));
    const labels = () => [...host.querySelectorAll('.tc-drawer .st-row .lbl')].map((l) => l.textContent);
    expect(labels()).toEqual(expect.arrayContaining(['LTC source', 'LTC device', 'LTC channel', 'LTC level']));
    // the output's own switch is on the tile, not a second time in the drawer
    expect(host.querySelector('.tc-drawer .toggle')).toBeNull();
    click(tile('clock'));
    expect(host.querySelectorAll('.tc-drawer')).toHaveLength(1);
    expect(labels()).toEqual(expect.arrayContaining(['Frame rate', 'When the transport stops', 'Timecode lead']));
    expect(labels()).not.toContain('LTC device');
    click(tile('clock'));
    expect(host.querySelector('.tc-drawer')).toBeNull();
  });

  it('a setting changed in the drawer is the Settings › TIMECODE setting', () => {
    act(() => root.render(<TimecodePanel />));
    click(tile('clock'));
    click([...host.querySelectorAll('.tc-drawer .seg > div')].find((d) => d.textContent === 'SILENT')!);
    expect(set().tcHold).toBe(false);
  });
});

describe('TIMECODE OUT dots', () => {
  it('two dots on each output\'s tile, coloured by what they found', () => {
    act(() => root.render(<TimecodePanel />));
    expect(host.querySelectorAll('.tc-dots')).toHaveLength(3);
    expect(dots().map((d) => d.className)).toEqual(['tc-dot ok', 'tc-dot ok', 'tc-dot steps', 'tc-dot bad', 'tc-dot off', 'tc-dot off']);
    // each pair sits on its own output's tile
    expect((['ltc', 'mtc', 'artnet'] as const).map((id) => tile(id).querySelectorAll('.tc-dot').length)).toEqual([2, 2, 2]);
    expect(tile('clock').querySelector('.tc-dot')).toBeNull();
  });

  it('each dot has its own hover card, never hidden from it', () => {
    act(() => root.render(<TimecodePanel />));
    const [, , mtcSync, mtcSpeed] = dots();
    expect(resolveHoverHelp(mtcSync)).toMatchObject({ title: 'MTC · IN SYNC', description: 'MTC is steps — what IN SYNC found. It sees StruKture\'s side only.' });
    expect(resolveHoverHelp(mtcSpeed)?.title).toBe('MTC · 100 % SPEED');
    expect(mtcSync.getAttribute('aria-label')).toBe('MTC in sync: steps label');
    expect(dots().some((d) => d.closest('[aria-hidden="true"]'))).toBe(false);
  });

  it('MTC and ART-NET hidden (the browser): only the LTC\'s two dots', () => {
    setDots({ mtc: output('mtc', 'off', 'off', true), artnet: output('artnet', 'off', 'off', true) });
    act(() => root.render(<TimecodePanel />));
    expect(dots()).toHaveLength(2);
  });

  it('a new reading re-draws the dots', () => {
    act(() => root.render(<TimecodePanel />));
    expect(dots()[0].className).toBe('tc-dot ok');
    act(() => setDots({ ltc: output('ltc', 'bad', 'idle') }));
    expect(dots()[0].className).toBe('tc-dot bad');
    expect(dots()[1].className).toBe('tc-dot idle');
  });

  it('the panel says what the dots are, and every control has specific hover help — tiles, an input and an open drawer too', () => {
    act(() => root.render(<TimecodePanel />));
    expect(host.textContent).toContain('The two dots after each output: IN SYNC (it carries the music\'s position — StruKture\'s side only) and 100 % SPEED (×1.00) — hover one for what it found.');
    const generic = () => auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`);
    expect(generic()).toEqual([]);
    click(host.querySelector('.tc-tile.tck-add')!);
    expect(generic()).toEqual([]);
    click([...host.querySelectorAll('.tc-add-item')].find((i) => i.textContent === 'MTC (MIDI device)')!);
    expect(generic()).toEqual([]);
    click(tile('artnet'));
    expect(generic()).toEqual([]);
  });
});

describe('the tiles\' digits run on the app\'s frame loop', () => {
  it('a frame writes the show clock and what the outputs carry — the playhead plus the song\'s TC offset — without a render', async () => {
    const [{ startTick }, { seekTo, setBuffer, useTransport }, { useApp }] = await Promise.all([import('@/engine/tick'), import('@/engine/clock'), import('@/store/app')]);
    let pending: FrameRequestCallback | null = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
    useApp.setState({ songs: [], activeSong: 0 });
    useApp.getState().addSong({ id: 'tc-tiles', name: 'Tiles', dur: 60, bpm: 120, nEv: 0, source: '', tcOffset: '01:00:00:00' });
    setBuffer(null);
    useTransport.setState({ playing: false, dur: 60, loopA: null, loopB: null });
    seekTo(0);
    act(() => root.render(<TimecodePanel />));
    const digits = (cls: string) => tile(cls).querySelector('.tc-digits')!;
    expect(digits('clock').textContent).toBe('01:00:00:00');
    const stop = startTick();
    try {
      seekTo(12.5);
      const before = digits('clock');
      (pending as FrameRequestCallback | null)?.(performance.now());
      // the same element, written by the loop: 12.5 s at 30 fps is 12 s and 15 frames
      expect(digits('clock')).toBe(before);
      expect(digits('clock').textContent).toBe('01:00:12:15');
      expect(digits('ltc').textContent).toBe('01:00:12:15');
      expect(digits('artnet').textContent).toBe('01:00:12:15');
      // one loop for the app: the panel asked for no frame of its own, and leaves none behind
      act(() => root.render(<div />));
      expect(pending).not.toBeNull();
    } finally {
      stop();
      useApp.setState({ songs: [], activeSong: 0 });
    }
  });
});
