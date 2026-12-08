/**
 * FILLER slots [0.58.0] — the help. Every control of a filler's SET LIST row and its ⋯ editor, of PERFORM's FILLERS
 * strip and of Settings › TRANSPORT › FILLER CUES says what it does (the hover audit); the ⋯ is a filler's, not the
 * catalog's "Song actions"; the NAME field has a card of its own; ↩ SONG says why it is unavailable; PANIC, the header
 * and the CUE QUEUE say what a filler changes; ? GUIDE opens the USER GUIDE at the FILLER section; FILLER CUES says what
 * a Notch app and a typed …/play send; and + PANEL finds PERFORM, DECK SYNC and SET TRACKER for "filler".
 */
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// (the settings and the app store first: the engine's import cycles load in the app's order)
import { defaultSettings, useSettings } from '@/settings/settings';
import { useApp } from '@/store/app';
import { allSongData, setActiveSong } from '@/engine/state';
import { setMappings } from '@/engine/routing';
import { setMoods } from '@/engine/moods';
import { fillerSpecOf, resetFillersForTest, useFillers } from '@/engine/fillers';
import { addFiller, setFillerCue, startFiller } from '@/engine/fillerEdits';
import { panic } from '@/engine/perform';
import { newTransportApp, type TransportApp } from '@/settings/transportPresets';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { FILLER_GUIDE } from '@/engine/fillerGuide';
import { PANEL_DETAILS, panelMatches } from '@/dock/panelCatalog';
import { auditHoverHelp, resolveHoverHelp } from './hoverHelpContent';
import { Drawer } from './Drawer';
import { PerformPanel } from '@/panels/Perform';
import { CueCallerPanel } from '@/panels/CueCaller';
import { SettingsOverlay } from '@/settings/SettingsOverlay';

// ? GUIDE opens the USER GUIDE panel at a section: the anchor it asks for is what is checked here
const guide = vi.hoisted(() => ({ opened: [] as (string | undefined)[] }));
vi.mock('@/panels/UserGuide', async (orig) => ({
  ...(await orig<typeof import('@/panels/UserGuide')>()),
  openUserGuide: (anchor?: string) => { guide.opened.push(anchor); },
}));

let host: HTMLDivElement, root: Root;
let ms = 1000;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  ms = 1000;
  vi.spyOn(performance, 'now').mockImplementation(() => ms);
  setFileStore(new MemoryFileStore());
  useSettings.getState().replace(defaultSettings());
  useApp.setState({ songs: [], activeSong: 0, ready: true, drawer: false, songMenu: -1, settingsOpen: false });
  allSongData().clear();
  setActiveSong(null);
  resetFillersForTest();
  setMappings([]);
  setMoods([]);
  guide.opened.length = 0;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount()); host.remove();
  useApp.getState().openSettings(false);
  setMappings([]);
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

/** a song of the set list (no audio: the help is what is read here) */
function song(id = 'song_a', name = 'Night Drive'): void {
  useApp.getState().addSong({ id, name, dur: 20, bpm: 120, nEv: 0, source: `C:\\Music\\${name}.wav` }, { activate: false });
}
const app = (name: string, preset: TransportApp['preset'], id: string, extra: Partial<TransportApp> = {}): TransportApp =>
  ({ ...newTransportApp(name, preset, '127.0.0.1', preset === 'notch' ? '9000' : '7000', true), id, ...extra });
const audit = () => auditHoverHelp(host).map(({ help }) => `${help.title}: ${help.description}`);
const help = (el: Element | null | undefined) => resolveHoverHelp(el as HTMLElement)!;
const byText = (sel: string, text: string) => [...host.querySelectorAll<HTMLElement>(sel)].find((el) => el.textContent?.trim().startsWith(text));

describe('SET LIST › a filler\'s row and its ⋯ editor', () => {
  it('every control says what it does — the ⋯ is the filler\'s, NAME has a card, ★ and the drag are on the row', () => {
    useSettings.getState().update('transportApps', [app('Resolume', 'resolume', 'tapp_r'), app('Notch', 'notch', 'tapp_n')]);
    song();
    const f = addFiller('FILLER CHILL');
    setFillerCue(f.id, 'tapp_r', '/composition/columns/3/connect');   // ↺ shows for Resolume
    act(() => { useApp.setState({ drawer: true, songMenu: useApp.getState().songs.findIndex((s) => s.id === f.id) }); });
    act(() => root.render(<Drawer />));
    expect(host.querySelector('.song.filler .fedit')).not.toBeNull();
    expect(audit()).toEqual([]);

    // the ⋯ opens the filler's settings — never the song menu's "Song actions"
    const more = help(host.querySelector('.song.filler .more'));
    expect(more).toMatchObject({ title: 'Filler settings', context: 'SET LIST' });
    expect(more.description).toBe('Close FILLER CHILL\'s settings.');
    act(() => { useApp.setState({ songMenu: -1 }); });
    expect(help(host.querySelector('.song.filler .more')).description).toBe('Open FILLER CHILL\'s settings: NAME, LOOP, BPM, DEFAULT, MOODS, the CUE each TRANSPORT app gets, ▶ START, ⧉ DUPLICATE, ✕ REMOVE and ? GUIDE.');
    // (a song's ⋯ keeps the catalog's card, without the lyrics its menu does not have)
    const songMore = help(host.querySelector('.song:not(.filler) .more'));
    expect(songMore.title).toBe('Song actions');
    expect(songMore.description).not.toMatch(/lyrics/);
    act(() => { useApp.setState({ songMenu: useApp.getState().songs.findIndex((s) => s.id === f.id) }); });

    // the row: the punt, the drag, and ★ — the DEFAULT, whose own title the row's card would swallow
    const row = help(host.querySelector('.song.filler .row'));
    expect(row.title).toBe('FILLER · FILLER CHILL');
    expect(row.description).toContain('drag the row to move it in the running order');
    expect(row.description).toContain('★ = the DEFAULT filler: DECK SYNC falls back to it.');

    // NAME: a field gets a card only with data-help — this one says what a rename re-targets
    const name = help(host.querySelector('.fedit input.name'));
    expect(name).toMatchObject({ title: 'Filler name', context: 'SET LIST' });
    expect(name.description).toMatch(/^Rename FILLER CHILL: Enter or a click away keeps the new name/);
    expect(name.description).toContain('/la/playctrl/timeline/fillerchill/play');
    expect(help(host.querySelector('.fedit input.bpm')).title).toBe('Filler BPM');
    // the Notch layer goes out only with PER-SONG on — off here, and the card says so
    const layer = [...host.querySelectorAll<HTMLElement>('.fedit input.bpm')].find((el) => el.getAttribute('placeholder') === 'layer')!;
    expect(help(layer).description).toContain('PER-SONG is off for Notch, so nothing goes out for it');
    // the address typed for Resolume, and the one Notch would get
    const addrs = [...host.querySelectorAll<HTMLElement>('.fedit input.addr')];
    expect(help(addrs[0]).description).toMatch(/^Typed for FILLER CHILL: Resolume gets this address when it starts — with TC CHASE on too\./);
    expect(help(addrs[1]).description).toMatch(/^Nothing goes to Notch when FILLER CHILL starts/);
    // REMOVE takes its MIDI button with it, DUPLICATE leaves it
    expect(help(byText('.fedit .chip', '✕ REMOVE')).description).toContain('learned MIDI button');
    expect(help(byText('.fedit .chip', '⧉ DUPLICATE')).description).toContain('its MIDI button');
    // with no help of its own, the catalog still reads a filler's ⋯ and row as a filler's — never "Song actions"
    const bare = host.querySelector<HTMLElement>('.song.filler .more')!;
    bare.removeAttribute('data-help'); bare.removeAttribute('data-help-title');
    expect(help(bare)).toMatchObject({ title: 'Filler settings' });
    expect(help(bare).description).toMatch(/^Open this filler’s settings/);
  });

  it('? GUIDE opens the USER GUIDE at the FILLER section and closes SET LIST', async () => {
    song();
    const f = addFiller('FILLER CHILL');
    act(() => { useApp.setState({ drawer: true, songMenu: useApp.getState().songs.findIndex((s) => s.id === f.id) }); });
    act(() => root.render(<Drawer />));
    const chip = byText('.fedit .chip', '? GUIDE')!;
    expect(help(chip)).toMatchObject({ title: 'Filler guide', context: 'SET LIST' });
    expect(help(chip).description).toMatch(/^Open the USER GUIDE at FILLER slots/);
    await act(async () => { chip.click(); });
    await vi.waitFor(() => expect(guide.opened).toEqual([FILLER_GUIDE]));
    await vi.waitFor(() => expect(useApp.getState().drawer).toBe(false));
    expect(FILLER_GUIDE).toBe('filler-slots--punt-when-a-track-has-no-visuals-0580');
  });

  it('+ FILLER says what a new one is: 4 bars at 120 BPM, the first the DEFAULT, every beat source, no undo', () => {
    act(() => { useApp.setState({ drawer: true }); });
    act(() => root.render(<Drawer />));
    const add = help(byText('.addsong', '+ FILLER'));
    for (const must of ['4 bars at 120 BPM', 'the first filler is the DEFAULT (★)', 'the followed deck, Ableton Link, ESSENTIA, the capture\'s tempo, else its own BPM', 'No undo'])
      expect([must, add.description.includes(must)]).toEqual([must, true]);
    expect(host.querySelector('.drawer .ft')!.textContent).toContain('+ FILLER adds a filler');
  });
});

describe('PERFORM › FILLERS', () => {
  const render = () => act(() => root.render(<div className="panel"><div className="ptitle">PERFORM</div><PerformPanel /></div>));
  const back = () => byText('.pf-btn', '↩ SONG')!;

  it('every control says what it does — ↩ SONG why it is unavailable, PANIC what it does to a filler', () => {
    song();
    addFiller('FILLER CHILL');
    render();
    expect(audit()).toEqual([]);
    expect(help(back())).toMatchObject({
      title: 'Back to the song', context: 'PERFORM', disabled: true,
      disabledReason: 'No filler is running — ↩ SONG goes back from a running filler to the song before it. Right-click still learns its MIDI button.',
    });
    expect(help(back()).description).toContain('shift-right-click unbinds');
    expect(help(host.querySelector('.pf-btn.panic'))).toMatchObject({ title: 'PANIC', disabled: false });
    expect(help(host.querySelector('.pf-btn.panic')).description).toContain('A running FILLER stops too — its stop cue goes out and its MOODS faders go back — and DECK SYNC FOLLOW then holds: it starts and brings back nothing until the deck plays another track, or you start a song or a filler.');
  });

  it('while a filler runs: the header says what it follows, a CUE QUEUE row moves nothing; after PANIC: not running', async () => {
    song();
    const f = addFiller('FILLER CHILL');
    await act(async () => { await startFiller(f.id); });
    expect(useFillers.getState().running).toBe(f.id);
    render();
    expect(audit()).toEqual([]);
    expect(help(back()).disabled).toBe(false);
    const meta = help(host.querySelector('.pf-songmeta'));
    expect(meta.title).toBe('FILLER · FILLER CHILL');
    expect(meta.description).toMatch(/^FILLER CHILL runs on its own BPM, 120\.0 — there is no live beat/);
    const cue = host.querySelector<HTMLElement>('.pf-cue')!;
    expect(help(cue).description).toBe('A FILLER plays on the live beat and has no playhead to move: a click here is ignored, with a LOG line. Its loop is the LOOP bars in its ⋯.');
    expect(host.querySelector('.pf-filler')!.textContent).toBe('★ FILLER CHILL');
    expect(help(host.querySelector('.pf-filler')).description).toMatch(/^FILLER CHILL is running — a click does nothing/);
    act(() => { panic(); });
    render();
    expect(host.querySelector('.pf-songmeta')!.textContent).toBe('filler · not running');
    expect(help(host.querySelector('.pf-songmeta')).description).toMatch(/^FILLER CHILL is the set list's active entry but is not running \(PANIC stops a filler\)\. A click on it .* starts it again; PLAY does not\.$/);
    expect(audit()).toEqual([]);
  });
});

describe('Settings › TRANSPORT › FILLER CUES', () => {
  async function open(apps: TransportApp[]): Promise<void> {
    await act(async () => {
      useSettings.getState().update('transportApps', apps);
      useApp.setState({ settingsOpen: true, stTab: 'transport' });
      root.render(createElement(SettingsOverlay));
    });
    for (const el of [...host.querySelectorAll<HTMLElement>('.st-act')].filter((x) => x.textContent?.startsWith('▾ ADDRESSES'))) act(() => el.click());
  }
  /** an app's row in TRANSPORT, found by its name field */
  const appBox = (appName: string) => [...host.querySelectorAll<HTMLElement>('.st-tapp')].find((t) => t.querySelector<HTMLInputElement>('input.name')?.value === appName)!;
  /** the FILLER CUES line's text of an app */
  const cuesDesc = (appName: string) => [...appBox(appName).querySelectorAll('.st-tapp-addr')].find((r) => r.querySelector('.lbl')?.textContent === 'FILLER CUES')!.querySelector('.desc')!.textContent;

  it('every control says what it does; ▾ ADDRESSES names FILLER CUES; the layer needs PER-SONG; an emptied address sends nothing', async () => {
    song();
    const f = addFiller('FILLER CHILL');
    // ▾ ADDRESSES closed: it says the fillers' cues are inside
    useSettings.getState().update('transportApps', [app('Notch', 'notch', 'tapp_n'), app('Resolume', 'resolume', 'tapp_r')]);
    useApp.setState({ settingsOpen: true, stTab: 'transport' });
    await act(async () => { root.render(createElement(SettingsOverlay)); });
    const closed = [...host.querySelectorAll<HTMLElement>('.st-act')].find((x) => x.textContent?.startsWith('▾ ADDRESSES'))!;
    expect(help(closed).description).toContain('FILLER CUES (what it gets when each filler starts)');
    // the TRANSPORT note says what a filler sends instead of a play
    expect(host.textContent).toContain('A FILLER sends no play: when one starts, the song\'s pause or stop goes out first — an app an address is typed for in that filler gets only a stop aimed at the song\'s own target (LightAct always its timeline\'s pause or stop) — then each app\'s FILLER CUE (▾ ADDRESSES)');
    await open([app('Notch', 'notch', 'tapp_n'), app('Resolume', 'resolume', 'tapp_r')]);
    expect(host.textContent).toContain('FILLER CUES');
    expect(audit()).toEqual([]);
    expect(cuesDesc('Notch')).toBe('what Notch gets when a filler starts — the address typed for it, else nothing; when the filler ends, a typed …/play address sends its …/stop');
    // the Notch layer field: nothing goes out with PER-SONG off
    const layer = appBox('Notch').querySelector<HTMLElement>('input[placeholder="layer 0…"]')!;
    expect(help(layer)).toMatchObject({ title: 'Notch layer', context: 'SETTINGS' });
    expect(help(layer).description).toContain('PER-SONG is off for Notch, so nothing goes out for it');
    // PER-SONG on: a Notch app's default is the layer typed for the filler, then its play — not a {song} address
    await open([app('Notch', 'notch', 'tapp_n', { perSong: true }), app('Resolume', 'resolume', 'tapp_r', { perSong: true })]);
    expect(cuesDesc('Notch')).toBe('what Notch gets when a filler starts — the address typed for it, else the layer typed for the filler, then its play; when the filler ends, a typed …/play address sends its …/stop');
    expect(help(appBox('Notch').querySelector('input[placeholder="layer 0…"]')).description).not.toContain('PER-SONG is off');
    expect(cuesDesc('Resolume')).toContain('else its PER-SONG {song} address with the filler\'s value or name; when the filler ends, a typed …/play address sends its …/stop; with nothing typed, its PER-SONG {song} stop address with the filler\'s value or name');
    expect(audit()).toEqual([]);
    // the per-song list leaves the fillers out: PER-SONG's own card says where theirs are (shown while it is off)
    await open([app('Resolume', 'resolume', 'tapp_r')]);
    const perSong = [...appBox('Resolume').querySelectorAll<HTMLElement>('.toggle')].find((t) => t.getAttribute('data-help-title') === 'PER-SONG')!;
    expect(help(perSong).description).toContain('The fillers are not in that list: FILLER CUES below sets what each one gets.');
    // an address typed, then emptied: nothing is sent — ↺ brings the default back
    act(() => { setFillerCue(f.id, 'tapp_r', ''); });
    const addr = [...appBox('Resolume').querySelectorAll<HTMLElement>('input.st-text')].find((el) => el.getAttribute('data-help-title') === 'Cue for FILLER CHILL')!;
    expect(help(addr).description).toBe('Emptied for FILLER CHILL: Resolume gets nothing when it starts — an emptied field sends nothing, it does not bring the default back. ↺ forgets what is typed, and Resolume then gets nothing.');
    expect(audit()).toEqual([]);
  });
});

describe('+ PANEL finds the filler panels', () => {
  it('a search for "filler" finds PERFORM, DECK SYNC and SET TRACKER; their descriptions say what a filler is there', () => {
    for (const key of ['perform', 'decksync', 'settracker'] as const) expect([key, panelMatches(key, 'filler')]).toEqual([key, true]);
    expect(panelMatches('perform', 'punt')).toBe(true);
    expect(PANEL_DETAILS.decksync.description).toContain('a track not in the set list starts the DEFAULT filler');
    expect(PANEL_DETAILS.perform.description).toContain('FILLERS');
  });
});

describe('a filler\'s ⋯ fields: Esc goes back, Enter keeps [0.58.0 review]', () => {
  const typeIn = (input: HTMLInputElement, text: string) => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(input, text); input.dispatchEvent(new Event('input', { bubbles: true })); });
  };
  const key = (el: HTMLElement, k: string) => act(() => { el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
  const field = (cls: string) => host.querySelector<HTMLInputElement>(`.fedit input.${cls}`)!;
  const filler = (id: string) => useApp.getState().songs.find((s) => s.id === id)!;

  it('NAME, BPM and CUE: Esc leaves the filler as it was (as the NAME card says); Enter takes what was typed', () => {
    useSettings.getState().update('transportApps', [app('Resolume', 'resolume', 'tapp_r')]);
    const f = addFiller('FILLER CHILL');
    act(() => { useApp.setState({ drawer: true, songMenu: useApp.getState().songs.findIndex((s) => s.id === f.id) }); });
    act(() => root.render(createElement(Drawer)));
    act(() => { field('name').focus(); }); typeIn(field('name'), 'FILLER PEAK'); key(field('name'), 'Escape');
    expect(filler(f.id).name).toBe('FILLER CHILL');
    act(() => { field('bpm').focus(); }); typeIn(field('bpm'), '128'); key(field('bpm'), 'Escape');
    expect(fillerSpecOf(filler(f.id)).bpm).toBe(120);
    act(() => { field('addr').focus(); }); typeIn(field('addr'), '/composition/col'); key(field('addr'), 'Escape');
    expect(useSettings.getState().set.transportApps![0].songAddr?.[f.id]).toBeUndefined();
    act(() => { field('name').focus(); }); typeIn(field('name'), 'FILLER PEAK'); key(field('name'), 'Enter');
    expect(filler(f.id).name).toBe('FILLER PEAK');
  });
});

describe('CUE CALLER with a filler as the active entry [0.58.0 review]', () => {
  it('running: it calls the songs\' cues; after PANIC: the filler is not running — never "This song has no cues … or the M key"', async () => {
    song();
    const f = addFiller('FILLER CHILL');
    await act(async () => { await startFiller(f.id); });
    await act(async () => { root.render(createElement(CueCallerPanel)); });
    expect(host.textContent).toContain('FILLER FILLER CHILL is running — a filler loops on the live beat and takes no cues; CUE CALLER calls the songs\' cues');
    act(() => { panic(); });
    await act(async () => { root.render(createElement(CueCallerPanel)); });
    expect(host.textContent).toContain('FILLER FILLER CHILL is not running — a filler takes no cues; CUE CALLER calls the songs\' cues: pick a song in SET LIST, or click the filler to start it.');
    expect(host.textContent).not.toContain('This song has no cues');
    expect(host.textContent).not.toContain('PANIC');   // the same state as a show opened on a filler: no cause is named
  });

  it('a set list of fillers only: no song to pick is offered', async () => {
    addFiller('FILLER CHILL');
    useApp.setState({ activeSong: 0 });
    await act(async () => { root.render(createElement(CueCallerPanel)); });
    expect(host.textContent).toContain('FILLER FILLER CHILL is not running — a filler takes no cues; CUE CALLER calls the songs\' cues: click the filler to start it.');
  });
});
