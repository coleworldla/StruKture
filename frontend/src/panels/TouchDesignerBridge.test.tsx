/**
 * TOUCHDESIGNER BRIDGE panel — layout C: the set list (every song but fillers, with its state chip), the inspector of the
 * selected song (START TC through setStartTc, a refusal shown and the old value kept), BAKE ALL's confirmation naming
 * the scenes it removes, NOT IN SET LIST rows with REMOVE, STANDBY's disabled writes, and help on every control.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearLog, logEntries } from '@/log/log';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { useApp } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { useBackup } from '@/engine/backupStore';
import { useProject } from '@/engine/projectStore';
import { allSongData, setActiveSong, songDataFor, type KfTrack } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { fakeComp, fakeFloat, installTdHost, type FakeTd } from '@/test/tdHost';
import { TD_PROTOCOL, type TdPar, type TdScenePayload } from '@/engine/tdProtocol';
import { bakeTdSong, connectTd, disconnectTd, selectTdSong, setSceneComp, setTdSettings, tdRecord, useTouchDesigner } from '@/engine/tdStore';
import { DEFAULT_ENGINES, outputEngineIndex, useTimecode } from '@/engine/timecode';
import { TouchDesignerBridgeCaption, TouchDesignerBridgePanel } from './TouchDesignerBridge';

let root: Root;
let el: HTMLDivElement;
let host: FakeTd;
const ids: string[] = [];

const fakeAnalysis = (dur: number): Analysis => ({ dur, beatDur: 0.5, bpm: 120, beats: [0], downbeats: [0], sections: [], totalBeats: dur * 2 } as unknown as Analysis);
const lanes = (): KfTrack[] => [
  { id: 'k1', name: 'geo1 › tx [-2..2]', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'smooth'], [16, 0.25, 'stepped']] },
  { id: 'k2', name: 'Speed', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5]] },
];
const tdLog = () => logEntries().filter((e) => e.src === 'touchdesigner').map((e) => e.msg);
const show = () => act(() => root.render(<><div className="hdr"><TouchDesignerBridgeCaption /></div><div data-panel-key="touchdesigner"><TouchDesignerBridgePanel /></div></>));
const text = () => el.textContent ?? '';
const audit = () => auditHoverHelp(el).map((x) => `${x.help.title}: ${x.help.description}`);
const rows = () => [...el.querySelectorAll<HTMLElement>('.tdb-row')];
/** by the song's name (its first text), not the marks after it: from TD, LIVE, a scene COMP overlap naming other songs */
const row = (name: string) => rows().find((r) => r.querySelector('.tdb-row-name')?.firstChild?.textContent === name)!;
const button = (label: string, within: ParentNode = el) => [...within.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === label)!;
const click = async (b: Element) => { await act(async () => { (b as HTMLElement).click(); }); };
const type = (input: HTMLInputElement, v: string) => act(() => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, v);
  input.dispatchEvent(new Event('input', { bubbles: true }));
});
const enter = (input: HTMLInputElement) => act(() => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
/** choose an option of a select by its text, as a click would */
const pick = (sel: HTMLSelectElement, label: string) => act(() => {
  const o = [...sel.options].find((x) => x.textContent === label)!;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(sel, o.value);
  sel.dispatchEvent(new Event('change', { bubbles: true }));
});

function addSong(name: string, sha: string, tc: string): string {
  const i = useApp.getState().addSong({ name, dur: 20, bpm: 120, nEv: 0, source: `C:/Music/${name}.wav`, tcOffset: tc, fingerprint: { sha256: sha.repeat(64), size: 1, durationSec: 20 } }, { activate: false });
  const id = useApp.getState().songs[i].id;
  const d = songDataFor(id);
  d.analysis = fakeAnalysis(20);
  d.kfTracks = lanes();
  d.paramGroups = [];
  d.touchdesigner = { sceneComp: `/project1/scenes/${name.toLowerCase().replace(/ /g, '_')}`, target: '/project1/scene', bindings: [] };
  return id;
}

/** a scene TouchDesigner holds of a song this set list does not have */
function strayScene(id: string, name: string): TdScenePayload {
  return {
    protocol: TD_PROTOCOL,
    scene: {
      id, name, order: 9, startTc: '02:00:00:00', startSec: 7200, fps: '30', rate: 60, length: 20, sceneComp: '/project1/scenes/low_tide', target: null,
      bakeVersion: 'v0', bakedAt: '2026-12-01T10:00:00.000Z', baker: 'test', worstError: 0, thumbAt: null,
    },
    channels: [{ id: 'c1', op: '/project1/scene', par: 'opacity', kind: 'float', lane: 'opacity', keys: [[0, 0, 'linear'], [1, 1, 'linear']] }],
  };
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  clearLog();
  setFileStore(new MemoryFileStore());
  useSettings.setState({ set: { ...defaultSettings(), fps: '30' } });
  useApp.setState({ songs: [], activeSong: 0 });
  allSongData().clear();
  setActiveSong(null);
  host = installTdHost();
  const toggle: TdPar = { ...fakeFloat('display'), style: 'Toggle', kind: 'toggle' };
  host.ops.set('/project1/scene', fakeComp('/project1/scene', [fakeFloat('opacity')], [{ path: '/project1/scene/geo1', name: 'geo1', type: 'geometryCOMP' }]));
  host.ops.set('/project1/scene/geo1', fakeComp('/project1/scene/geo1', [fakeFloat('tx', { normMin: -5, normMax: 5 }), toggle], []));
  host.ops.set('/project1/scenes', fakeComp('/project1/scenes', [], [{ path: '/project1/scenes/paper_moons', name: 'paper_moons', type: 'baseCOMP' }]));
  host.ops.set('/project1/scenes/paper_moons', fakeComp('/project1/scenes/paper_moons'));
  setTdSettings({ host: '127.0.0.1', port: 47940, pin: '', autoConnect: false });
  useTouchDesigner.setState({ connected: false, status: null, error: '', busy: null, progress: null, selected: null, inspects: {}, thumbs: {}, lastBake: null, lastBakeAll: null });
  ids.length = 0;
  ids.push(addSong('Paper Moons', 'a', '01:00:00:00'), addSong('Night Signal', 'b', '01:05:00:00'), addSong('Glass Harbor', 'c', '01:10:00:00'));
  useApp.getState().addSong({ name: 'Mara Vell Walk-in', dur: null, bpm: 120, nEv: 0, source: '', filler: { bars: 4, bpm: 120 } }, { activate: false });
  setActiveSong(ids[0]);
  // a project open and loaded: the set list goes to TouchDesigner and scene COMPs set there come back
  useProject.setState({ started: true, loading: false });
  el = document.createElement('div');
  document.body.appendChild(el);
  root = createRoot(el);
});

afterEach(() => {
  act(() => root.unmount());
  el.remove();
  disconnectTd();
  host.uninstall();
  useBackup.setState({ native: false, enabled: false, role: 'off' });
  vi.unstubAllGlobals();
});

describe('TOUCHDESIGNER BRIDGE panel', () => {
  it('lists every set-list song but fillers with its state chip', async () => {
    await act(async () => { await connectTd(); });
    await act(async () => { await bakeTdSong(ids[0]); });
    show();
    expect(rows().map((r) => r.querySelector('.tdb-row-name')!.firstChild!.textContent)).toEqual(['Paper Moons', 'Night Signal', 'Glass Harbor']);
    expect(rows().map((r) => r.querySelector('.tdb-row-n')!.textContent)).toEqual(['01', '02', '03']);
    expect(row('Paper Moons').querySelector('.tdb-state')!.textContent).toBe('BAKED');
    expect(row('Night Signal').querySelector('.tdb-state')!.textContent).toBe('NOT BAKED');
    expect(row('Glass Harbor').querySelector('.tdb-row-tc')!.textContent).toBe('01:10:00:00');
    expect(text()).not.toContain('Mara Vell Walk-in');
    // the strip: a block a scene, the connection pill names TouchDesigner's project
    expect(el.querySelectorAll('.tdb-strip .tdb-blk').length).toBeGreaterThanOrEqual(3);
    expect(el.querySelector('.tdb-pill')!.textContent).toContain('night_signal_show.toe');
  });

  it("editing START TC writes the song's TC offset", async () => {
    act(() => selectTdSong(ids[1]));
    show();
    const tc = el.querySelector<HTMLInputElement>('.tdb-insp input[aria-label="START TC"]')!;
    expect(tc.value).toBe('01:05:00:00');
    type(tc, '01:06:30:15');
    enter(tc);
    expect(useApp.getState().songs[1].tcOffset).toBe('01:06:30:15');
    expect(tdLog()).toContain('START TC — Night Signal at 01:06:30:15');
    expect(row('Night Signal').querySelector('.tdb-row-tc')!.textContent).toBe('01:06:30:15');
  });

  it('a malformed START TC is refused and the old value stays', async () => {
    act(() => selectTdSong(ids[1]));
    show();
    const tc = el.querySelector<HTMLInputElement>('.tdb-insp input[aria-label="START TC"]')!;
    type(tc, '1:6:30');
    enter(tc);
    expect(useApp.getState().songs[1].tcOffset).toBe('01:05:00:00');
    expect(el.querySelector('.tdb-insp .tdb-tc-refused')!.textContent).toContain('START TC must be HH:MM:SS:FF at 30');
    expect(el.querySelector<HTMLInputElement>('.tdb-insp input[aria-label="START TC"]')!.value).toBe('01:05:00:00');
  });

  it("BAKE ALL's confirmation names the scenes it will remove", async () => {
    host.scenes.set('song_gone', strayScene('song_gone', 'Low Tide'));
    await act(async () => { await connectTd(); });
    show();
    await click(button('BAKE ALL'));
    const confirm = el.querySelector('.tdb-confirm')!;
    expect(confirm.textContent).toContain('Low Tide');
    expect(confirm.textContent).toMatch(/remove/i);
    expect(host.scenes.has('song_gone')).toBe(true);
    await click(button('BAKE ALL AND REMOVE', confirm));
    await settle();
    expect(host.scenes.has('song_gone')).toBe(false);
    expect(host.scenes.has(ids[0])).toBe(true);
    expect(tdLog().some((m) => /^REMOVE — Low Tide/.test(m))).toBe(true);
    expect(el.querySelector('.tdb-confirm')).toBeNull();
  });

  it('NOT IN SET LIST rows offer REMOVE', async () => {
    host.scenes.set('song_gone', strayScene('song_gone', 'Low Tide'));
    await act(async () => { await connectTd(); });
    show();
    const stray = el.querySelector<HTMLElement>('.tdb-row.stray')!;
    expect(stray.textContent).toContain('Low Tide');
    expect(stray.querySelector('.tdb-state')!.textContent).toBe('NOT IN SET LIST');
    await click(button('REMOVE', stray));
    await settle();
    expect(host.scenes.has('song_gone')).toBe(false);
    expect(tdLog()).toContain('REMOVE — Low Tide');
    expect(el.querySelector('.tdb-row.stray')).toBeNull();
  });

  it('STANDBY disables BAKE with a reason', async () => {
    await act(async () => { await connectTd(); });
    act(() => selectTdSong(ids[0]));
    act(() => useBackup.setState({ native: true, enabled: true, role: 'standby' }));
    show();
    for (const label of ['BAKE', 'BAKE ALL', 'SEND TIMES', '+ ADD SCENE']) {
      const b = button(label);
      expect(b.disabled, label).toBe(true);
      expect(b.getAttribute('data-help-disabled'), label).toMatch(/STANDBY/);
    }
    // looking stays possible: a row selects, the connection opens
    expect(row('Night Signal').closest('[data-standby-ok]')).not.toBeNull();
    expect(el.querySelector('.tdb-gear')!.closest('[data-standby-ok]')).not.toBeNull();
  });

  it('unnamed lanes show by their display name ("Track N") in LANES → PARS and the link editor', async () => {
    const kf = songDataFor(ids[0]).kfTracks;
    kf.splice(0, kf.length, { ...kf[1], id: 'u1', name: '' }, { ...kf[1], id: 'n1', name: 'Speed' }, { ...kf[1], id: 'u2', name: '' });
    act(() => selectTdSong(ids[0]));
    show();
    const lanesShown = () => [...el.querySelectorAll<HTMLElement>('.tdb-lane')].map((b) => [b.textContent, b.getAttribute('data-help-title')]);
    expect(lanesShown()).toEqual([['Track 1', 'Track 1'], ['Speed', 'Speed'], ['Track 3', 'Track 3']]);
    await click(el.querySelectorAll('.tdb-lane')[2]);
    expect(el.querySelector('.tdb-link-h')!.textContent).toBe('Track 3 → not linked');
  });

  it('⚙ CONNECTION has the TOUCHDESIGNER PROJECT row: the .toe, CHOOSE…, OPEN IN TOUCHDESIGNER, and the wait for the component', async () => {
    show();
    await click(el.querySelector('.tdb-gear')!);
    const proj = () => el.querySelector<HTMLElement>('.tdb-proj')!;
    expect(proj().textContent).toContain('TOUCHDESIGNER PROJECT');
    expect(proj().querySelector('.tdb-proj-path')!.textContent).toBe('none chosen');
    const open = () => button('OPEN IN TOUCHDESIGNER', proj());
    expect(button('CHOOSE…', proj())).toBeTruthy();
    expect(open().disabled).toBe(true);
    expect(open().getAttribute('data-help-disabled')).toMatch(/CHOOSE…/);
    // the project's own .toe, kept with the StruKture project
    act(() => useSettings.getState().update('tdProject', 'D:\\Shows\\Northline Tour\\Night Signal.toe'));
    expect(proj().querySelector('.tdb-proj-path')!.textContent).toBe('Night Signal.toe');
    expect(proj().querySelector('.tdb-proj-path')!.getAttribute('data-help')).toContain('D:\\Shows\\Northline Tour\\Night Signal.toe');
    expect(open().disabled).toBe(false);
    // outside the desktop app the refusal shows in the row and the LOG
    await click(open());
    await settle();
    expect(proj().textContent).toContain('opening TouchDesigner works in the StruKture desktop app');
    expect(tdLog()).toContain('OPEN — opening TouchDesigner works in the StruKture desktop app');
    // started and waiting: the panel says to load the component until it answers
    act(() => useTouchDesigner.setState({ opening: 'D:\\Shows\\Northline Tour\\Night Signal.toe' }));
    const wait = () => el.querySelector('.tdb-opening')?.textContent ?? '';
    expect(wait()).toContain('Load strukture_timeline.tox (GET COMPONENT) into the project if it isn\'t there yet');
    expect(wait()).toContain('Night Signal.toe');
    await act(async () => { await connectTd(); });
    expect(el.querySelector('.tdb-opening')).toBeNull();
    const controls = [...el.querySelectorAll<HTMLElement>('.tdb-proj button, .tdb-proj .tdb-proj-path')];
    expect(controls.filter((c) => !c.getAttribute('data-help-title') || !c.getAttribute('data-help'))).toEqual([]);
    expect(audit()).toEqual([]);
  });

  it('while TouchDesigner plays the show, BAKE asks for a second click and says why', async () => {
    await act(async () => { await connectTd(); });
    host.clock = { ...host.clock, state: 'LOCKED', held: false, tc: '01:00:02:00' };
    await act(async () => { await connectTd(); });
    act(() => selectTdSong(ids[0]));
    show();
    await click(button('BAKE'));
    expect(host.scenes.size).toBe(0);
    expect(text()).toContain('show is running: click BAKE NOW to bake anyway');
    expect(text()).toMatch(/a bake holds TouchDesigner's main thread/);
    await click(button('BAKE NOW'));
    await act(async () => { await vi.waitFor(() => expect(host.scenes.has(ids[0])).toBe(true)); });
    // BAKE ALL the same
    await click(button('BAKE ALL'));
    expect(text()).toContain('show is running: click BAKE ALL NOW to bake every song anyway');
    await click(button('BAKE ALL NOW'));
    await act(async () => { await vi.waitFor(() => expect(host.scenes.has(ids[1])).toBe(true)); });
  });

  it('INCOMPLETE: the chip, the lanes left out in the inspector; a refusal shows as the action\'s, not the connection\'s', async () => {
    songDataFor(ids[0]).kfTracks.push({ id: 'k9', name: 'geo1 › ty', addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
    await act(async () => { await connectTd(); });
    await act(async () => { await bakeTdSong(ids[0]); });
    act(() => selectTdSong(ids[0]));
    show();
    expect(row('Paper Moons').querySelector('.tdb-state')!.textContent).toBe('INCOMPLETE');
    expect(text()).toContain('left out geo1 › ty: /project1/scene/geo1 has no parameter ty');
    const banner = el.querySelector('.tdb-error')!;
    expect(banner.textContent).toMatch(/^BAKE Paper Moons: 1 bound lane was left out/);
    expect(useTouchDesigner.getState().error).toBe('');
  });

  it('a song with a scene and no linked lane can be baked; the PREVIEW TouchDesigner reports shows in the title bar with STOP', async () => {
    const kf = songDataFor(ids[0]).kfTracks;
    kf.splice(0, kf.length, { id: 'k2', name: 'Speed', addr: '', color: '#fff', smooth: false, keys: [[0, 0.5]] });
    await act(async () => { await connectTd(); });
    act(() => selectTdSong(ids[0]));
    show();
    expect(button('BAKE').disabled).toBe(false);
    await click(button('BAKE'));
    await act(async () => { await vi.waitFor(() => expect(host.scenes.get(ids[0])?.channels).toEqual([])); });
    host.preview = { id: ids[0], at: 4, play: false };
    await act(async () => { await connectTd(); });
    expect(el.querySelector('.lk-preview')!.textContent).toBe('PREVIEW · Paper Moons');
    expect(button('STOP PREVIEW')).toBeTruthy();
    await click(button('STOP'));
    await act(async () => { await vi.waitFor(() => expect(host.preview).toBeNull()); });
  });

  it('the title bar names the clock source, its Latency and glitches; a Show Rate off the show\'s rate says what to do', async () => {
    host.clock = { source: 'timecode', state: 'LOCKED', held: false, tc: '01:00:04:12', fps: '30', seconds: 3604.4, dropouts: 0, glitches: 3, latencyMs: 150 };
    await act(async () => { await connectTd(); });
    show();
    const bar = () => el.querySelector('.tdb-bar')!.textContent ?? '';
    expect(bar()).toContain('LTC/MTC · 30');
    expect(bar()).toContain('3 GLITCHES');
    expect(bar()).toContain('LATENCY 150 ms');
    // TouchDesigner's Show Rate is 60 (the pretend component's), the set list's timecode 30
    const hint = 'TouchDesigner plays at 60 fps, the show is 30 — set SHOW RATE 30 in TouchDesigner, press MATCH, then BAKE ALL';
    expect(text()).toContain(hint);
    for (const [source, label] of [['artnet', 'ART-NET · 30'], ['chop', 'CHOP SECONDS'], ['internal', 'INTERNAL'], ['project', 'PROJECT']] as const) {
      host.clock = { ...host.clock, source, glitches: 0 };
      await act(async () => { await connectTd(); });
      expect([source, el.querySelector('.tdb-bar .tdb-lbl')!.textContent]).toEqual([source, label]);
    }
    // on its own clock it adds no Latency: none shown
    expect(bar()).not.toContain('LATENCY');
    expect(bar()).not.toContain('GLITCH');
    host.rate = 30;
    await act(async () => { await connectTd(); });
    expect(text()).not.toContain('set SHOW RATE');
    expect(audit()).toEqual([]);
  });

  // [0.63.1] TIMECODE OUT is saved with each project and starts off: a new project left the component LOST with no word why
  it('waiting for timecode StruKture does not send: the title bar says which, and TURN ON ART-NET TC OUT switches it on', async () => {
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((e) => ({ ...e, on: false })) });
    host.clock = { source: 'artnet', state: 'LOST', held: false, tc: '00:00:00:00', fps: '30', seconds: 0, dropouts: 0, latencyMs: 0 };
    await act(async () => { await connectTd(); });
    show();
    const feed = () => el.querySelector<HTMLElement>('.tdb-bar .tdb-nofeed');
    expect(feed()!.textContent).toBe('NO ART-NET TC SENT');
    expect(feed()!.getAttribute('data-help')).toContain('each project keeps its own TIMECODE OUT');
    await click(button('TURN ON ART-NET TC OUT'));
    expect(useSettings.getState().set).toMatchObject({ anTcOut: true, anHost: '127.0.0.1', anPort: '6454' });
    expect(outputEngineIndex()).toBeGreaterThanOrEqual(0);
    expect(feed()).toBeNull();
    expect(button('TURN ON ART-NET TC OUT')).toBeUndefined();
    expect(tdLog()).toContain('TURN ON ART-NET TC OUT — Art-Net timecode out to 127.0.0.1:6454, ENG 1 generating');
    // locked (another device may be the show's clock): nothing to say
    act(() => useSettings.getState().update('anTcOut', false));
    host.clock = { ...host.clock, state: 'LOCKED' };
    await act(async () => { await connectTd(); });
    expect(feed()).toBeNull();
    // LTC / MTC through its Timecode OP, no timecode sent at all: OPEN TIMECODE opens Settings › TIMECODE
    useTimecode.setState({ engines: DEFAULT_ENGINES().map((e) => ({ ...e, on: false })) });
    host.clock = { ...host.clock, source: 'timecode', state: 'LOST' };
    await act(async () => { await connectTd(); });
    expect(feed()!.textContent).toBe('NO TIMECODE SENT');
    act(() => useApp.getState().openSettings(false));
    await click(button('OPEN TIMECODE'));
    expect([useApp.getState().settingsOpen, useApp.getState().stTab]).toEqual([true, 'tc']);
    expect(audit()).toEqual([]);
    // a desk's Art-Net timecode seen feeding it — LOCKED while StruKture has sent none for a while — then its stopping is
    // the desk's: nothing said, until another TouchDesigner (DISCONNECT) starts over
    const t0 = Date.now();
    const now = vi.spyOn(Date, 'now');
    try {
      host.clock = { ...host.clock, source: 'artnet', state: 'LOCKED' };
      now.mockReturnValue(t0 + 60_000);
      await act(async () => { await connectTd(); });
      expect(useTouchDesigner.getState().clockElsewhere).toEqual({ artnet: true });
      expect(tdLog()).toContain('the component locks to Art-Net timecode StruKture does not send — another device is the show\'s clock');
      host.clock = { ...host.clock, state: 'LOST' };
      await act(async () => { await connectTd(); });
      expect(feed()).toBeNull();
      act(() => disconnectTd());
      expect(useTouchDesigner.getState().clockElsewhere).toEqual({});
    } finally { now.mockRestore(); }
  });

  it('⚙ CONNECTION › MEASURE LATENCY: refused with the reason while StruKture is stopped; a measurement offers SET', async () => {
    host.clock = { source: 'timecode', state: 'LOCKED', held: false, tc: '01:00:04:12', fps: '30', seconds: 3604.4, dropouts: 0, latencyMs: 0 };
    await act(async () => { await connectTd(); });
    show();
    await click(el.querySelector('.tdb-gear')!);
    const lat = () => el.querySelector<HTMLElement>('.tdb-conn-lat')!;
    expect(lat().textContent).toContain('LATENCY');
    expect(lat().querySelector('.tdb-val')!.textContent).toBe('0 ms');
    await click(button('MEASURE LATENCY', lat()));
    await act(async () => { await vi.waitFor(() => expect(useTouchDesigner.getState().busy).toBeNull()); });
    expect(lat().textContent).toContain('StruKture is not playing');
    expect(tdLog().some((m) => m.startsWith('MEASURE LATENCY — StruKture is not playing'))).toBe(true);
    // a measurement (as the store keeps it): SET sends its Latency
    act(() => useTouchDesigner.setState({ actionError: null, latency: { at: '2026-12-13T20:00:00Z', samples: 30, medianMs: 151.4, spreadMs: 12, currentMs: 0, proposedMs: 151, clamped: false, source: 'timecode', songId: ids[0] } }));
    expect(lat().textContent).toContain('TouchDesigner trails the sound by 151 ms beyond its 0 ms · 30 readings, spread 12 ms');
    await click(button('SET 151 ms', lat()));
    await act(async () => { await vi.waitFor(() => expect(host.clock.latencyMs).toBe(151)); });
    await settle();
    expect(lat().querySelector('.tdb-val')!.textContent).toBe('151 ms');
    expect(button('SET 151 ms', lat())).toBeUndefined();
    expect(tdLog()).toContain('LATENCY — TouchDesigner\'s Latency is 151 ms (was 0)');
    // a STANDBY measures but does not SET
    act(() => useTouchDesigner.setState({ latency: { at: '2026-12-13T20:00:00Z', samples: 30, medianMs: 20, spreadMs: 12, currentMs: 151, proposedMs: 171, clamped: false, source: 'timecode', songId: ids[0] } }));
    act(() => useBackup.setState({ native: true, enabled: true, role: 'standby' }));
    expect(button('SET 171 ms', lat()).disabled).toBe(true);
    expect(button('SET 171 ms', lat()).getAttribute('data-help-disabled')).toMatch(/STANDBY/);
    expect(button('MEASURE LATENCY', lat()).disabled).toBe(false);
    const controls = [...lat().querySelectorAll<HTMLElement>('button')];
    expect(controls.filter((c) => !c.getAttribute('data-help-title') || !c.getAttribute('data-help'))).toEqual([]);
    expect(audit()).toEqual([]);
  });

  it('ADD SCENES FOR ALL SONGS: a COMP for each song without one, a second click while the show runs; "from TD" marks; a component too old says GET COMPONENT', async () => {
    delete songDataFor(ids[1]).touchdesigner!.sceneComp;
    delete songDataFor(ids[2]).touchdesigner!.sceneComp;
    await act(async () => { await connectTd(); });
    act(() => selectTdSong(ids[0]));
    show();
    const add = () => button('ADD SCENES FOR ALL SONGS') ?? button('ADD SCENES NOW');
    expect(add().disabled).toBe(false);
    expect(add().getAttribute('data-help')).toContain('(2 now)');
    await click(add());
    await act(async () => { await vi.waitFor(() => expect(tdRecord(ids[2])?.sceneComp).toBe('/project1/scenes/Glass_Harbor')); });
    await settle();
    expect(tdRecord(ids[1])!.sceneComp).toBe('/project1/scenes/Night_Signal');
    expect(text()).toContain('ADD SCENES — 2 made · 1 skipped · 0 failed');
    // made from the choice beside it: DEFAULT (TouchDesigner's Default Template) unless another is picked
    const sentTemplates = () => host.requests.filter((q) => q.url.endsWith('/scenecomp')).map((q) => (JSON.parse(q.body!) as { template?: unknown }).template);
    expect(sentTemplates()).toEqual([true, true]);
    const tpl = el.querySelector<HTMLSelectElement>('.tdb-actions select.tdb-tpl')!;
    expect([...tpl.options].map((o) => o.textContent)).toEqual(['DEFAULT', '2D', '3D', 'CUSTOM', 'EMPTY']);
    expect(tpl.selectedOptions[0].textContent).toBe('DEFAULT');
    pick(tpl, 'EMPTY');
    expect(el.querySelector<HTMLSelectElement>('.tdb-actions select.tdb-tpl')!.selectedOptions[0].textContent).toBe('EMPTY');
    expect(add().disabled).toBe(true);
    expect(add().getAttribute('data-help-disabled')).toBe('Every set-list song has a scene COMP.');
    // while TouchDesigner plays the show: a second click
    act(() => setSceneComp(ids[2], ''));
    host.clock = { ...host.clock, state: 'LOCKED', held: false, tc: '01:00:02:00' };
    await act(async () => { await connectTd(); });
    const before = host.requests.filter((q) => q.url.endsWith('/scenecomp')).length;
    await click(add());
    expect(button('ADD SCENES NOW')).toBeTruthy();
    expect(text()).toMatch(/making scene COMPs holds TouchDesigner's main thread.* — show is running: click ADD SCENES NOW to make them anyway/);
    expect(host.requests.filter((q) => q.url.endsWith('/scenecomp')).length).toBe(before);
    await click(button('ADD SCENES NOW'));
    await act(async () => { await vi.waitFor(() => expect(tdRecord(ids[2])?.sceneComp).toBe('/project1/scenes/Glass_Harbor_2')); });
    expect(sentTemplates().pop()).toBe(false);
    // + ADD SCENE › NEW SCENE COMP: the same choice, 3D
    act(() => setSceneComp(ids[2], ''));
    await click(button('+ ADD SCENE'));
    const popTpl = el.querySelector<HTMLSelectElement>('.tdb-pop select.tdb-tpl')!;
    expect(popTpl.selectedOptions[0].textContent).toBe('EMPTY');
    pick(popTpl, '3D');
    host.echoTemplate = true;
    // the show still runs: NEW SCENE COMP asks for a second click too
    await click(button('NEW SCENE COMP'));
    await settle();
    expect(button('NEW SCENE COMP NOW')).toBeTruthy();
    expect(el.querySelector('.tdb-pop')!.textContent).toMatch(/making a scene COMP holds TouchDesigner's main thread.* — show is running: click NEW SCENE COMP NOW to make it anyway/);
    expect(host.requests.filter((q) => q.url.endsWith('/scenecomp')).length).toBe(before + 1);
    expect(audit()).toEqual([]);
    await click(button('NEW SCENE COMP NOW'));
    await act(async () => { await vi.waitFor(() => expect(tdRecord(ids[2])?.sceneComp).toBe('/project1/scenes/Glass_Harbor_3')); });
    expect(sentTemplates().pop()).toBe('3d');
    expect(useTouchDesigner.getState().selected).toBe(ids[2]);
    // a component that says what it made it from: the inspector says so
    expect(el.querySelector('.tdb-insp')!.textContent).toContain('made by TouchDesigner from the 3D template');
    act(() => selectTdSong(ids[0]));
    // a scene COMP given in TouchDesigner, newer than StruKture's: "from TD" in the row and the inspector
    host.clock = { ...host.clock, state: 'LOST', tc: null };
    host.setlist = [{ id: ids[0], name: 'Paper Moons', order: 0, startTc: '01:00:00:00', sceneComp: '/project1/scenes/paper_alt', assignedBy: 'td', assignedAt: new Date(Date.now() + 1000).toISOString() }];
    await act(async () => { await connectTd(); });
    await settle();
    expect(row('Paper Moons').querySelector('.tdb-fromtd')!.textContent).toBe('from TD');
    expect(row('Night Signal').querySelector('.tdb-fromtd')).toBeNull();
    expect(el.querySelector('.tdb-kv .tdb-fromtd')!.textContent).toBe('from TD');
    expect(tdLog()).toContain('TouchDesigner gave Paper Moons the scene /project1/scenes/paper_alt');
    expect(audit()).toEqual([]);
    // an older component: said once, with GET COMPONENT
    expect(text()).not.toContain('too old to take the set list');
    host.noSetlist = true;
    act(() => disconnectTd());
    await act(async () => { await connectTd(); });
    expect(text()).toContain('This Strukture Timeline is too old to take the set list');
    expect(el.querySelector('.tdb-statusline button')!.textContent).toBe('GET COMPONENT');
    expect(audit()).toEqual([]);
  });

  it('lanes outside the scene COMP are marked in the row and the inspector; another scene COMP moves the lanes inside it, said under SCENE COMP; lanes named for another song\'s scene are named, at BAKE too', async () => {
    const k = (id: string, name: string): KfTrack => ({ id, name, addr: '', color: '#fff', smooth: false, keys: [[0, 0, 'linear'], [8, 1, 'linear']] });
    songDataFor(ids[0]).kfTracks.push(k('k3', 'paper_moons › opacity'), k('k4', 'night_signal › geo1 › tx'));
    host.ops.set('/project1/scenes/paper_moons', fakeComp('/project1/scenes/paper_moons', [fakeFloat('opacity')]));
    host.ops.set('/project1/scenes/paper_v2', fakeComp('/project1/scenes/paper_v2', [fakeFloat('opacity')]));
    await act(async () => { await connectTd(); });
    act(() => selectTdSong(ids[0]));
    show();
    // geo1 › tx binds under the TARGET, outside the scene COMP
    const out = row('Paper Moons').querySelector('.tdb-row-out')!;
    expect(out.textContent).toBe('1 lane outside the scene COMP');
    expect(out.getAttribute('data-help')).toMatch(/^geo1 › tx \[-2\.\.2\] → \/project1\/scene\/geo1\. TouchDesigner cooks and shows a song's scene COMP/);
    expect(el.querySelector('.tdb-insp .tdb-outside')!.textContent).toBe('1 LANE OUTSIDE THE SCENE COMP: geo1 › tx [-2..2] → /project1/scene/geo1 — move them inside it, or LINK them again.');
    expect(el.querySelector('.tdb-insp')!.textContent).toContain("NOT BOUND: night_signal › geo1 › tx — named for another song's scene COMP: LINK them here.");
    // another scene COMP: the lane inside the old one moves, its name follows
    const sc = el.querySelector<HTMLInputElement>('.tdb-insp input[aria-label="SCENE COMP"]')!;
    type(sc, '/project1/scenes/paper_v2');
    enter(sc);
    await act(async () => { await vi.waitFor(() => expect(tdRecord(ids[0])?.sceneComp).toBe('/project1/scenes/paper_v2')); });
    await settle();
    expect(songDataFor(ids[0]).kfTracks.map((x) => x.name)).toEqual(['geo1 › tx [-2..2]', 'Speed', 'paper_v2 › opacity', 'night_signal › geo1 › tx']);
    expect(el.querySelector('.tdb-insp .tdb-repoint')!.textContent).toBe('1 lane now drives /project1/scenes/paper_v2');
    expect(tdLog()).toContain('SCENE — Paper Moons: 1 lane now drives /project1/scenes/paper_v2');
    // BAKE says the same of the lanes
    await act(async () => { await bakeTdSong(ids[0]); });
    const notes = [...el.querySelectorAll('.tdb-insp .tdb-bake-note')].map((n) => n.textContent);
    expect(notes).toEqual([
      expect.stringMatching(/^the lane geo1 › tx \[-2\.\.2\] drives operators outside its scene COMP \/project1\/scenes\/paper_v2/),
      expect.stringMatching(/^not bound: night_signal › geo1 › tx — named for another song's scene COMP/),
    ]);
    expect(audit()).toEqual([]);
  });

  it('a scene COMP inside another song\'s: both rows say so in red, the inspector too, with hover help', async () => {
    act(() => selectTdSong(ids[1]));
    show();
    expect(el.querySelector('.tdb-row-warn')).toBeNull();
    // Glass Harbor's COMP elsewhere: only Paper Moons' is under /project1/scenes
    songDataFor(ids[2]).touchdesigner!.sceneComp = '/project1/glass_harbor';
    let warnings: string[] = [];
    act(() => { warnings = setSceneComp(ids[1], '/project1/scenes'); });
    expect(warnings).toHaveLength(1);
    expect(tdRecord(ids[1])!.sceneComp).toBe('/project1/scenes');
    expect(row('Night Signal').querySelector('.tdb-row-warn')!.textContent).toBe('contains the scene of Paper Moons');
    expect(row('Paper Moons').querySelector('.tdb-row-warn')!.textContent).toBe('inside the scene of Night Signal');
    expect(row('Glass Harbor').querySelector('.tdb-row-warn')).toBeNull();
    expect(el.querySelector('.tdb-insp .tdb-overlap')!.textContent).toMatch(/^SCENE COMP contains the scene of Paper Moons — it can black that scene out/);
    expect(row('Night Signal').querySelector('.tdb-row-warn')!.getAttribute('data-help')).toMatch(/^Night Signal's scene COMP contains the scene of Paper Moons\. TouchDesigner switches a scene COMP off/);
    expect(tdLog().some((m) => m.startsWith('SCENE — the scene COMP of Night Signal, /project1/scenes, contains the scene of Paper Moons'))).toBe(true);
    expect(audit()).toEqual([]);
    // side by side again: gone
    act(() => { setSceneComp(ids[1], '/project1/scenes/night_signal'); });
    expect(el.querySelector('.tdb-row-warn')).toBeNull();
    expect(el.querySelector('.tdb-insp .tdb-overlap')).toBeNull();
  });

  it('SHORTEN LANE NAMES gives an old lane its short name, LINKED as it bound; CREATE LANES names from the scene COMP; the title bar shows the output and the thumbnails keep its shape', async () => {
    host.output = { w: 3840, h: 1080, aspect: '32:9', fit: 'fit' };
    host.ops.set('/project1/scenes/paper_moons', fakeComp('/project1/scenes/paper_moons', [fakeFloat('hue', { label: 'Hue', normMax: 2 })]));
    await act(async () => { await connectTd(); });
    await act(async () => { await vi.waitFor(() => expect(useTouchDesigner.getState().inspects['/project1/scene/geo1']).toBeTruthy()); });
    act(() => selectTdSong(ids[0]));
    show();
    expect(el.querySelector('.tdb-bar .tdb-out')!.textContent).toBe('3840×1080 · 32:9');
    expect(el.querySelector<HTMLElement>('.tdb-body')!.style.getPropertyValue('--tdb-ar')).toBe(String(3840 / 1080));
    // SHORTEN LANE NAMES: the long name made before short names
    expect(button('SHORTEN LANE NAMES').disabled).toBe(false);
    expect(button('SHORTEN LANE NAMES').getAttribute('data-help')).toContain('1 lane now.');
    await click(button('SHORTEN LANE NAMES'));
    await act(async () => { await vi.waitFor(() => expect(songDataFor(ids[0]).kfTracks[0].name).toBe('geo1 › tx')); });
    expect(tdLog()).toContain('SHORTEN LANE NAMES — Paper Moons: geo1 › tx [-2..2] → geo1 › tx');
    expect(tdRecord(ids[0])!.bindings).toMatchObject([{ laneId: 'k1', op: '/project1/scene/geo1', par: 'tx', lo: -2, hi: 2 }]);
    await settle();
    expect(button('SHORTEN LANE NAMES').disabled).toBe(true);
    expect(button('SHORTEN LANE NAMES').getAttribute('data-help-disabled')).toBe('Every bound lane of this song has its short name (or a name of its own).');
    // CREATE LANES: from the scene COMP first, named after it
    await click(button('CREATE LANES…'));
    const from = el.querySelector<HTMLSelectElement>('.tdb-link select')!;
    expect(from.value).toBe('/project1/scenes/paper_moons');
    expect([...from.options].map((o) => o.value)).toEqual(['/project1/scenes/paper_moons', '/project1/scene', '/project1/scene/geo1']);
    await act(async () => { await vi.waitFor(() => expect(el.querySelector('.tdb-link input[type="checkbox"]')).not.toBeNull()); });
    await click(el.querySelector('.tdb-link input[type="checkbox"]')!);
    await click(button('CREATE 1'));
    const made = songDataFor(ids[0]).kfTracks.at(-1)!;
    expect(made.name).toBe('paper_moons › Hue');
    expect(tdRecord(ids[0])!.bindings.find((b) => b.laneId === made.id)).toMatchObject({ op: '/project1/scenes/paper_moons', par: 'hue', kind: 'float', lo: 0, hi: 2 });
    expect(audit()).toEqual([]);
    // without the output in the status: 16:9, no label
    delete host.output;
    await act(async () => { await connectTd(); });
    expect(el.querySelector('.tdb-bar .tdb-out')).toBeNull();
    expect(el.querySelector<HTMLElement>('.tdb-body')!.style.getPropertyValue('--tdb-ar')).toBe(String(16 / 9));
  });

  it('the GPU readout in the title bar (red when hot), each row\'s scene GPU state, JUMPS, and what TouchDesigner noticed in a bake; none of it from an older component', async () => {
    await act(async () => { await connectTd(); });
    act(() => selectTdSong(ids[0]));
    show();
    expect(el.querySelector('.tdb-gpu')).toBeNull();
    expect(el.querySelector('.tdb-row-gpu')).toBeNull();
    expect(text()).not.toContain('JUMP');
    host.clock = { ...host.clock, jumps: 2 };
    host.gpu = {
      controlCook: true, unload: true, method: 'progressive', budgetMs: 2, prerollSec: 4, delayFrames: 2,
      scenes: [{ comp: '/project1/scenes/paper_moons', state: 'live', mem_mb: 25 }, { comp: '/project1/scenes/night_signal/', state: 'unloaded', mem_mb: 0 }],
      card: { name: 'Test Card', source: 'nvml', loadPct: 52, vramUsedGb: 6.2, vramTotalGb: 23.9, tempC: 62, powerW: 180 },
    };
    await act(async () => { await connectTd(); });
    const gpu = () => el.querySelector<HTMLElement>('.tdb-bar .tdb-gpu')!;
    expect(gpu().textContent).toBe('GPU 52% · 6.2/23.9 GB · 62°C');
    expect(gpu().classList.contains('hot')).toBe(false);
    expect(row('Paper Moons').querySelector('.tdb-row-gpu')!.textContent).toBe('LIVE 25 MB');
    expect(row('Night Signal').querySelector('.tdb-row-gpu')!.textContent).toBe('UNLOADED');
    expect(row('Glass Harbor').querySelector('.tdb-row-gpu')).toBeNull();
    expect(text()).toContain('2 JUMPS');
    host.gpu = { ...host.gpu, card: { ...host.gpu.card!, tempC: 87 } };
    await act(async () => { await connectTd(); });
    expect(gpu().classList.contains('hot')).toBe(true);
    expect(gpu().getAttribute('data-help')).toContain('Hot now — 87 °C');
    // a bake TouchDesigner took with a remark: in the inspector, and the LOG
    host.replyWarnings = ['out1 renders at 1280×720, the output at 1920×1080: it is scaled'];
    await click(button('BAKE'));
    await act(async () => { await vi.waitFor(() => expect(el.querySelector('.tdb-insp .tdb-td-warn')).not.toBeNull()); });
    expect(el.querySelector('.tdb-insp .tdb-td-warn')!.textContent).toBe('TouchDesigner: out1 renders at 1280×720, the output at 1920×1080: it is scaled');
    expect(tdLog()).toContain('BAKE Paper Moons — TouchDesigner: out1 renders at 1280×720, the output at 1920×1080: it is scaled');
    expect(audit()).toEqual([]);
  });

  it('the PIN is not shown as it is typed', async () => {
    show();
    await click(el.querySelector('.tdb-gear')!);
    const pin = [...el.querySelectorAll<HTMLInputElement>('input')].find((i) => i.getAttribute('data-help-title') === 'PIN')!;
    expect(pin.type).toBe('password');
  });

  it('every button carries data-help', async () => {
    host.scenes.set('song_gone', strayScene('song_gone', 'Low Tide'));
    await act(async () => { await connectTd(); });
    act(() => selectTdSong(ids[0]));
    show();
    await click(el.querySelector('.tdb-gear')!);
    await click(button('+ ADD SCENE'));
    await click(button('CREATE LANES…'));
    await click(button('SET THUMBNAIL…'));
    await click(el.querySelector('.tdb-lane')!);
    await click(button('PICK'));
    await settle();
    await click(button('BAKE ALL'));
    expect(el.querySelector('.tdb-picker')!.textContent).toContain('paper_moons');
    expect(el.querySelector('.tdb-conn')).not.toBeNull();
    expect(el.querySelector('.tdb-link')).not.toBeNull();
    const controls = [...el.querySelectorAll<HTMLElement>('button, input, select, .tdb-row, .tdb-lane')];
    expect(controls.length).toBeGreaterThan(25);
    const bare = controls.filter((c) => !c.getAttribute('data-help-title') || !c.getAttribute('data-help')).map((c) => c.outerHTML.slice(0, 120));
    expect(bare).toEqual([]);
    expect(audit()).toEqual([]);
  });
});
