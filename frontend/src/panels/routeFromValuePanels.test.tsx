/**
 * Right-click a live value [0.42.0] (D10): every host the route menu has — REALTIME's lanes, plugin lanes and dots,
 * ESSENTIA's meters, chroma notes and deck meters, DECK VIEWER's waveforms, beats and bar, a LIVE ANALYSIS band, the
 * KEYFRAMES lane dialog and the SIGNAL NOTES lane menu — keeps WebView2's own menu away and opens the route menu with its
 * sources and the one it starts on, and says so in its hover help. What right-click already means elsewhere stays: the
 * ANALYSIS canvas deletes a band, MOODS, TEMPO and SN VEL MIDI-learn, and a text field keeps its own menu.
 */
import { act, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// the band under the pointer, as the test puts it (the canvases have no geometry in jsdom)
const under = vi.hoisted(() => ({ band: null as null | import('@/engine/state').Band }));
vi.mock('@/engine/drawAnalysis', async (orig) => ({
  ...(await orig<typeof import('@/engine/drawAnalysis')>()),
  anHit: () => (under.band ? { bd: under.band, zone: 'body' as const } : { bd: null, zone: 'spec' as const }),
}));
// the native host, where a test asks for it (REALTIME's CAPTURE button is there only)
const host0 = vi.hoisted(() => ({ native: false }));
vi.mock('@/bridge/juce', async (orig) => {
  const m = await orig<typeof import('@/bridge/juce')>();
  return { ...m, isNative: () => host0.native || m.isNative() };
});

import { RealtimePanel } from './Realtime';
import { EssentiaPanel } from './Essentia';
import { DeckViewerPanel } from './DeckViewer';
import { LivePanel } from './Live';
import { AnalysisPanel } from './Analysis';
import { MoodsPanel } from './Moods';
import { SignalNotesPanel } from './SignalNotes';
import { Transport } from '@/shell/Transport';
import { KfMenu } from '@/shell/KfMenus';
import { LaneMenu } from '@/shell/NoteOverlays';
import { closeRouteMenu, useRouteMenu } from '@/shell/routeMenuStore';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { useApp, type Song } from '@/store/app';
import { E, allSongData, setActiveSong, setNotes, songDataFor } from '@/engine/state';
import type { Analysis } from '@/engine/analysis';
import { ESS_FEATURES, resetEssentiaForTest } from '@/engine/essentia';
import { registerAnalyzer, resetAnalyzers } from '@/engine/analyzers';
import { useDeckSync, type DjSnapshot } from '@/engine/deckSync';
import type { DjDeck } from '@/engine/deckMatch';
import { clearDeckVisuals } from '@/engine/deckVisual';
import { setMoods } from '@/engine/moods';
import { clearHistory } from '@/engine/notes';
import { useTransport } from '@/engine/clock';
import { usePrefs } from '@/persist/prefs';
import { useTempo } from '@/engine/tempo';
import { useUiScale } from '@/shell/uiScale';
import { setFileStore } from '@/persist/fs';
import { MemoryFileStore } from '@/persist/fsMemory';
import { defaultSettings, useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { ESSENTIA_DEFAULTS } from '@/settings/essentiaConfig';

let host: HTMLDivElement;
let root: Root;

const song: Song = { id: 'song_a', name: 'Night Drive', dur: 20, bpm: 120, nEv: 0, tcOffset: '00:00:00:00', source: '', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } };
function analysis(): Analysis {
  const c = new Float32Array(600).fill(0.5);
  return { dur: 20, sr: 44100, bpm: 120, beatDur: 0.5, totalBeats: 40, beats: [0], downbeats: [0],
    C: { full: c, low: c, bass: c, mid: c, high: c, pitch: c, energy: c, brightness: c, vocal: c, density: c },
    flux: c, wpk: c, pitchData: c, events: { KICK: [], SNARE: [], HAT: [] }, allEvents: [], bassNotes: [],
    sections: [{ start: 0, end: 20, name: 'Verse', color: '#abcdef', e: 0.5 }] } as unknown as Analysis;
}
const deck = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '192.168.1.22', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 65, beatInBar: 1, positionSec: 75.25, positionKnown: true, seenAgeMs: 20, precise: true,
  gridTimed: false, trackLengthSec: 245, playingForMs: 4000, onAirForMs: 4000, statusAgeMs: 30,
  track: { state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: 'Night Drive', artist: '', album: '', key: '8A', genre: '', durationSec: 245, bpm: 124, beats: 500, firstBeatSec: 0.3, trackKey: 'k2', waveform: '3band' },
  ...p,
}) as DjDeck;
const snap = (decks: DjDeck[]): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'online', message: '', error: '', joined: true, ourDevice: 4, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks,
});
const DECK2 = ['low', 'mid', 'high', 'level', 'hit', 'beat', 'bar'].map((f) => `deck:2:${f}`);

function mount(el: ReactNode) {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(el));
}
/** a right-click as WebView2 delivers it; the event, to read defaultPrevented */
function rightClick(el: Element, init: MouseEventInit = {}): MouseEvent {
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40, button: 2, ...init });
  act(() => { el.dispatchEvent(ev); });
  return ev;
}
const menu = () => useRouteMenu.getState().menu;
const keys = () => menu()?.sources.map((s) => s.v) ?? [];
const audit = () => auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`);
const helpOf = (el: Element | null) => el?.getAttribute('data-help') ?? '';

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 510, 200));
  useSettings.getState().replace(defaultSettings());
  allSongData().clear();
  setActiveSong(null);
  useApp.setState({ songs: [song], activeSong: 0, ready: true, midiLearn: null, kfMenu: null, laneMenu: null });
  E.kfTracks = [{ id: 'dim', name: 'Dimmer', addr: '', color: '#ff4d8f', smooth: false, keys: [[2, 0.5]] }];
  E.paramGroups = [];
  E.lanes = [{ name: 'Drums', color: '#ff5c33' }];
  E.bands = [
    { id: 'b1', name: 'KICK', lo: 40, hi: 120, thr: -24, smooth: 0.2, color: '#ff5c33' },
    { id: 'b2', name: 'HATS', lo: 6000, hi: 12000, thr: -30, smooth: 0.2, color: '#7dd8ff' },
  ];
  under.band = null;
  closeRouteMenu();
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  closeRouteMenu();
  useApp.setState({ midiLearn: null });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('REALTIME', () => {
  afterEach(() => act(() => resetAnalyzers()));

  it('a lane, a plugin lane and every dot open the route menu with their sources; the gain field keeps its own menu', () => {
    registerAnalyzer({ id: 'audioslice', slug: 'as', name: 'AudioSlice', enabled: () => true, status: () => ({ text: 'on', fg: '#6ee7b7' }),
      lanes: () => [{ key: 'kick.onset', name: 'kick hit', color: '#ff5c33', kind: 'hit', addr: '/as/kick' }] });
    mount(<RealtimePanel />);
    const lanes = [...host.querySelectorAll('.rt-lanes > .rt-lane')];
    expect(rightClick(lanes[0]).defaultPrevented).toBe(true);
    expect([keys(), menu()?.from]).toEqual([['rt:energy'], 'REALTIME']);
    act(() => closeRouteMenu());
    const gain = rightClick(lanes[0].querySelector('input.rt-gain')!);
    expect([gain.defaultPrevented, menu()]).toEqual([false, null]);                 // X16
    expect(rightClick(host.querySelector('.rt-plug .rt-lane')!).defaultPrevented).toBe(true);
    expect(keys()).toEqual(['ext:audioslice.kick.onset']);
    const dots = [...host.querySelectorAll('.rt-ev')].map((d) => { act(() => closeRouteMenu()); const e = rightClick(d); return [d.textContent, e.defaultPrevented, keys()]; });
    expect(dots).toEqual([
      ['onsetEvent @0.45', true, ['rt:onset']], ['drumsEvent @0.55', true, ['rt:drumsLikelihood']],
      ['beat', true, ['on:beat', 'phase:beat']], ['bar', true, ['on:bar', 'phase:bar']], ['phrase', true, ['on:phrase']],
    ]);
    // /strukture/realtime/<lane> goes out only with Publish all realtime lanes on — off by default
    expect(useSettings.getState().set.natOsc).toBe(false);
    expect(helpOf(lanes[0])).toBe('The live energy level, 0–1 — RT·energy in ROUTING, and /strukture/realtime/energy while Settings › OSC & NETWORK › Publish all realtime lanes is on. Right-click to make an OSC, MIDI CC, MIDI NOTE or DMX route from it.');
    expect(audit()).toEqual([]);
  });

  it('CAPTURE says the lanes go out as /strukture/realtime/<lane> only while Publish all realtime lanes is on', () => {
    host0.native = true;
    try {
      mount(<RealtimePanel />);
      expect(helpOf(host.querySelector('.rt-arm'))).toBe('Start the native realtime analyzer on the source picked to the left. Its levels drive the lanes below and the RT· routing sources (each lane also sent as /strukture/realtime/<lane> while Settings › OSC & NETWORK › Publish all realtime lanes is on); LTC (audio in) timecode is decoded from this capture too.');
    } finally { host0.native = false; }
  });
});

describe('ESSENTIA', () => {
  beforeEach(() => {
    resetEssentiaForTest();
    try { localStorage.removeItem('strukture.essentia.mode'); } catch { /* none */ }
    useSettings.setState((s) => ({ set: { ...s.set, essentia: { ...ESSENTIA_DEFAULTS }, deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } }));
  });
  afterEach(() => act(() => { useDeckSync.setState({ snap: null, matches: {} }); resetEssentiaForTest(); }));

  it('a meter and a chroma note open their ESS· source; a deck\'s meter offers that deck\'s and the followed deck\'s', () => {
    useDeckSync.setState({ snap: snap([deck()]), snapAt: performance.now(), matches: {}, following: 0 });
    mount(<EssentiaPanel />);
    const first = ESS_FEATURES.find((f) => !f.id.startsWith('chroma'))!;
    expect(rightClick(host.querySelector('.ess-meter')!).defaultPrevented).toBe(true);
    expect([keys(), menu()?.from]).toEqual([[`ess:${first.id}`], 'ESSENTIA']);
    act(() => closeRouteMenu());
    const a = host.querySelectorAll('.ess-cell')[9];
    expect(rightClick(a).defaultPrevented).toBe(true);
    expect(keys()).toEqual(['ess:chroma9']);
    expect(a.getAttribute('data-help-title')).toBe('ESS·CHROMA A');
    expect(audit()).toEqual([]);
    act(() => closeRouteMenu());
    act(() => ([...host.querySelectorAll('.tc-follow')].find((e) => e.textContent === 'DECKS') as HTMLElement).click());
    const meter = host.querySelector('.ess-deckgrid .ess-meter')!;
    const id = meter.getAttribute('data-help-title')!;
    expect(rightClick(meter).defaultPrevented).toBe(true);
    expect(menu()?.sources.map((s) => s.name)).toEqual([id, id.replace(/^DECK 2·/, 'DECK·')]);
    expect(keys()[0]).toMatch(/^deckess:2:/);
    expect(keys()[1]).toMatch(/^deckess:f:/);
    expect(audit()).toEqual([]);
  });
});

describe('DECK VIEWER', () => {
  beforeEach(() => {
    clearDeckVisuals();
    useSettings.setState((s) => ({ set: { ...s.set, deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } }));
    useDeckSync.setState({ snap: snap([deck()]), snapAt: performance.now(), matches: {}, following: 2 });
  });
  afterEach(() => act(() => { useDeckSync.setState({ snap: null, matches: {} }); }));

  it('the waveform and overview start on LEVEL, the beats on BEAT, the bar on BAR — all seven of the deck\'s sources', () => {
    mount(<DeckViewerPanel />);
    const picks = ['canvas.dv-scroll', 'canvas.dv-over', '.dv-beats', '.dv-barbeat'].map((sel) => {
      act(() => closeRouteMenu());
      const e = rightClick(host.querySelector(sel)!);
      return [sel, e.defaultPrevented, menu()?.from, keys(), menu()?.sources[menu()!.pick].name];
    });
    expect(picks).toEqual([
      ['canvas.dv-scroll', true, 'DECK VIEWER', DECK2, 'DECK 2·LEVEL'], ['canvas.dv-over', true, 'DECK VIEWER', DECK2, 'DECK 2·LEVEL'],
      ['.dv-beats', true, 'DECK VIEWER', DECK2, 'DECK 2·BEAT'], ['.dv-barbeat', true, 'DECK VIEWER', DECK2, 'DECK 2·BAR'],
    ]);
    expect(helpOf(host.querySelector('canvas.dv-scroll'))).toContain('Right-click to make an OSC, MIDI CC, MIDI NOTE or DMX route from DECK 2·LEVEL');
    expect(audit()).toEqual([]);
  });
});

describe('LIVE ANALYSIS', () => {
  it('a band opens the menu for its BAND· level; off a band WebView2\'s menu is kept away and nothing opens', () => {
    mount(<LivePanel />);
    const canvas = host.querySelector('canvas')!;
    const off = rightClick(canvas);
    expect([off.defaultPrevented, menu()]).toEqual([true, null]);
    under.band = E.bands[1];
    expect(rightClick(canvas).defaultPrevented).toBe(true);
    expect([keys(), menu()?.from]).toEqual([['an:b2'], 'LIVE ANALYSIS']);
    expect(E.bands.map((b) => b.id)).toEqual(['b1', 'b2']);                         // never deletes here
    expect(audit()).toEqual([]);
  });

  it('a right-press on a band never drags it — the mouse moving before the menu leaves its edges and threshold as they were', () => {
    mount(<LivePanel />);
    const canvas = host.querySelector('canvas')!;
    const press = (button: number) => {
      const at = (type: string, clientX: number) => act(() => { canvas.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button, clientX, clientY: 40 })); });
      at('pointerdown', 200); at('pointermove', 260); at('pointerup', 260);
    };
    under.band = E.bands[1];
    const before = { ...E.bands[1] };
    press(2);
    expect([E.bands[1].lo, E.bands[1].hi, E.bands[1].thr]).toEqual([before.lo, before.hi, before.thr]);
    // the left button still drags it
    press(0);
    expect(E.bands[1].lo).not.toBe(before.lo);
  });
});

describe('KEYFRAMES and SIGNAL NOTES — the item in their lane menus', () => {
  it('KEYFRAMES › LANE: "Make a route from this lane…" closes the dialog and opens the route menu where it stood', () => {
    songDataFor('song_a').analysis = analysis();
    songDataFor('song_a').kfTracks = E.kfTracks;
    act(() => setActiveSong('song_a'));
    E.kfTracks = songDataFor('song_a').kfTracks;
    useApp.setState({ kfMenu: { x: 120, y: 80, target: 'lane', trId: 'dim', from: 'list' } });
    mount(<KfMenu />);
    const item = [...host.querySelectorAll<HTMLElement>('.kfmenu .item')].find((i) => i.textContent?.includes('Make a route from this lane…'))!;
    expect(item.getAttribute('data-help')).toMatch(/^Open the route menu for KEY·Dimmer: an OSC, MIDI CC, MIDI NOTE or DMX route/);
    expect(audit()).toEqual([]);
    act(() => item.click());
    expect(useApp.getState().kfMenu).toBeNull();
    expect(menu()).toMatchObject({ x: 120, y: 80, from: 'KEYFRAMES', pick: 0 });
    expect(keys()).toEqual(['kf:dim']);
  });

  it('SIGNAL NOTES › lane menu: the item opens the route menu for NOTE·<lane> where the lane menu stood', () => {
    useApp.setState({ laneMenu: { x: 15, y: 25, lane: 0 } });
    mount(<LaneMenu />);
    const item = [...host.querySelectorAll<HTMLElement>('.item')].find((i) => i.textContent?.includes('Make a route from this lane…'))!;
    expect(item.textContent).toBe('↗Make a route from this lane… (OSC, MIDI CC, MIDI NOTE, DMX)');
    expect(item.getAttribute('data-help')).toBe('Open the route menu for NOTE·Drums: OSC, MIDI CC, MIDI NOTE — each note played for its own length — or DMX.');
    act(() => item.click());
    expect(useApp.getState().laneMenu).toBeNull();
    expect(menu()).toMatchObject({ x: 15, y: 25, from: 'SIGNAL NOTES' });
    expect(keys()).toEqual(['sn:0']);
  });
});

describe('what right-click already means stays', () => {
  it('ANALYSIS: right-click on a band still deletes it — no route menu', () => {
    songDataFor('song_a').analysis = analysis();
    act(() => setActiveSong('song_a'));
    clearHistory();
    mount(<AnalysisPanel />);
    under.band = E.bands[1];
    const e = rightClick(host.querySelector('canvas')!);
    expect(e.defaultPrevented).toBe(true);
    expect(E.bands.map((b) => b.id)).toEqual(['b1']);
    expect(menu()).toBeNull();
  });

  it('MOODS: the fader still MIDI-learns', () => {
    setMoods([{ id: 'm1', name: 'Calm', color: '#7dd8ff', weight: 0, mods: {} }]);
    mount(<MoodsPanel />);
    expect(rightClick(host.querySelector('.md-fader')!).defaultPrevented).toBe(true);
    expect(useApp.getState().midiLearn).toBe('mood:m1');
    expect(menu()).toBeNull();
    act(() => setMoods([]));
  });

  it('TEMPO: still MIDI-learns', () => {
    mount(<Transport />);
    expect(rightClick(host.querySelector('.tempo')!).defaultPrevented).toBe(true);
    expect(useApp.getState().midiLearn).toBe('tempo');
    expect(menu()).toBeNull();
  });

  it('SN VEL: still MIDI-learns', () => {
    setFileStore(new MemoryFileStore());
    clearHistory();
    songDataFor('song_a').analysis = analysis();
    act(() => setActiveSong('song_a'));
    E.lanes = [{ name: 'Notes', color: '#ff4d8f' }]; E.snOff = 0; E.snZoom = 1; E.snSolo = null; E.snRowPx = 0; E.snScrollY = 0;
    setNotes([{ id: 'n1', lane: 0, start: 8, dur: 4, label: 'n1', velocity: 0.8, curve: 'hold' }]);
    usePrefs.setState((s) => ({ snSnap: true, snGrid: 0.5, editorVisibility: { ...s.editorVisibility, notes: { ...s.editorVisibility.notes, tempo: false } }, rev: s.rev + 1 }));
    useTempo.setState({ open: false, requestedTime: undefined });
    useTransport.setState({ playing: false, dur: 20 }); useUiScale.setState({ pct: 100 });
    mount(<SignalNotesPanel />);
    expect(rightClick(host.querySelector('.sn-vel')!).defaultPrevented).toBe(true);
    expect(useApp.getState().midiLearn).toBe('vel');
    expect(menu()).toBeNull();
  });
});
