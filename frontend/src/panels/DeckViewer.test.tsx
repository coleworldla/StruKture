import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// the desktop host, for ADOPT CUES' click only [0.40.0]: the other cases render as the browser build does
// (hoisted: a store asks isNative() as the modules load)
const host0 = vi.hoisted(() => ({ native: false }));
vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => host0.native,
  hasNativeFunction: () => host0.native,
  invoke: vi.fn(async (name: string) => (name === 'djLinkTrackCues'
    ? { ok: true, player: 2, key: 'k2', state: 'ok', cueState: 'done', source: 'ext', scope: { hotMax: 8, memory: true, names: true, colours: true },
      cues: [{ hot: 1, loop: false, startMs: 61002, name: 'Drop', rgb: '#ff007f', colorId: 0 }, { hot: 0, loop: false, startMs: 30000, name: '', rgb: '', colorId: 0 }] }
    : { ok: true })),
}));
vi.mock('@/engine/libraryStore', async (orig) => ({ ...(await orig<typeof import('@/engine/libraryStore')>()), scheduleSongRecordWrite: vi.fn() }));

import { DeckViewerPanel } from './DeckViewer';
import { setActiveSong, songDataFor } from '@/engine/state';
import { useTransport } from '@/engine/clock';
import { useApp, type Song } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { useDeckSync, type DjSnapshot } from '@/engine/deckSync';
import type { DjDeck } from '@/engine/deckMatch';
import { clearDeckVisuals, decodePlayerVisual, rememberVisualForTest } from '@/engine/deckVisual';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { clearDeckArtForTest, rememberArtForTest } from '@/engine/deckArt';
import { usePrefs } from '@/persist/prefs';

let host: HTMLDivElement;
let root: Root;

const song = (name: string): Song => ({ id: `song_${name}`, name, dur: 245, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: `C:\\Show\\${name}.wav`, jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' } });
const deck = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '192.168.1.22', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 1.5, trackBpm: 124, effectiveBpm: 125.86, beat: 65, beatInBar: 1, positionSec: 75.25, positionKnown: true, seenAgeMs: 20, precise: true,
  gridTimed: false, trackLengthSec: 245, playingForMs: 4000, onAirForMs: 4000, statusAgeMs: 30,
  track: { state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: 'Night Drive', artist: 'Test Artist', album: '', key: '8A', genre: '', durationSec: 245, bpm: 124, beats: 500, firstBeatSec: 0.3, trackKey: 'k2', waveform: '3band',
    cues: 9, cueSource: 'ext', cueState: 'done' },
  ...p,
});
const snap = (decks: DjDeck[]): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'online', message: 'joined as player 4', error: '', joined: true, ourDevice: 4, interfaceIp: '', interfaceName: '',
  mixerPresent: true, mixerName: 'DJM-V10', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks,
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  clearDeckVisuals();
  useApp.setState({ songs: [song('Night Drive')], activeSong: 0 });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  host0.native = false;
  useTransport.setState({ playing: false });
  setActiveSong(null);
});

const adoptButton = () => [...host.querySelectorAll<HTMLButtonElement>('.dv-save')].find((b) => b.textContent!.startsWith('ADOPT'));
const helpOf = (el: Element) => el.getAttribute('data-help') ?? '';

describe('DECK VIEWER panel', () => {
  it('asks to switch DECK SYNC on when it is off', () => {
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: false } } });
    useDeckSync.setState({ snap: null, matches: {}, following: 0 });
    act(() => root.render(<DeckViewerPanel />));
    expect(host.textContent).toContain('SWITCH DECK SYNC ON');
    // no deck — but the six player slots, empty, each with LOAD TRACK [0.59.6]
    expect(host.querySelectorAll('.dv-deck:not(.dv-slot)')).toHaveLength(0);
    expect(host.querySelectorAll('.dv-slot')).toHaveLength(6);
  });

  it('CLEAR DECKS [0.59.8]: off with nothing to clear; it forgets a gone player\'s last track, the slot empty again', () => {
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } });
    useDeckSync.setState({ snap: snap([]), matches: {}, following: 0, lastSeen: {} });
    act(() => root.render(<DeckViewerPanel />));
    const button = () => [...host.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'CLEAR DECKS')!;
    expect(button().disabled).toBe(true);
    act(() => useDeckSync.setState({ lastSeen: { 3: { deck: deck({ player: 3, positionSec: 61 }), at: Date.now() } } }));
    expect(host.querySelector('.dv-slot.held')).toBeTruthy();
    expect(button().disabled).toBe(false);
    act(() => button().click());
    expect(useDeckSync.getState().lastSeen).toEqual({});
    expect(host.querySelector('.dv-slot.held')).toBeNull();
    expect(button().disabled).toBe(true);
  });

  it('a fader bar beside each player\'s deck [0.59.11]: the mixer\'s level with its cap when the host sends one, else ON AIR full or empty — none for MIX', () => {
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } });
    useDeckSync.setState({ snap: snap([deck({ player: 2, fader: 0.4 }), deck({ player: 3, onAir: true }), deck({ player: 4, onAir: false, onAirFromMixer: false })]), snapAt: performance.now(), matches: {}, following: 0 });
    act(() => root.render(<DeckViewerPanel />));
    const bar = (p: number) => [...host.querySelectorAll('.dv-deck:not(.dv-slot)')].find((d) => d.querySelector('.dv-num')?.textContent === String(p))!.querySelector<HTMLElement>('.dv-fader')!;
    const fill = (p: number) => bar(p).querySelector<HTMLElement>('.dv-fader-fill')!.style.height;
    expect([bar(2).className, fill(2), bar(2).querySelector<HTMLElement>('.dv-fader-cap')?.style.bottom]).toEqual(['dv-fader mixer', '40%', '40%']);
    expect(helpOf(bar(2))).toBe('Channel 2\'s fader on the mixer, live: 40 %.');
    expect([bar(3).className, fill(3), bar(3).querySelector('.dv-fader-cap')]).toEqual(['dv-fader air', '100%', null]);
    expect(helpOf(bar(3))).toMatch(/^Channel 3 is on air \(the mixer's on-air flag\): full when on air, empty when not\./);
    expect([fill(4), helpOf(bar(4))]).toEqual(['0%', expect.stringMatching(/^Channel 4 is off air \(the player's own flag — no mixer heard\)/)]);
  });

  it('shows every deck with its waveform canvases, track, tempo, the song and where the waveform came from', () => {
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } });
    rememberVisualForTest(decodePlayerVisual({ key: 'k2', style: '3band', entryBytes: 3, data: btoa(String.fromCharCode(10, 20, 30, 40, 50, 60)) })!);
    useDeckSync.setState({
      snap: snap([deck(), deck({ player: 1, playing: false, onAir: false, master: false, track: { ...deck().track, title: '', artist: '', rekordboxId: 0, trackKey: '', waveform: '', durationSec: 0 }, trackLengthSec: 0 })]),
      snapAt: performance.now(), matches: { 2: { i: 0, score: 1, how: 'linked' }, 1: null }, following: 2,
    });
    act(() => root.render(<DeckViewerPanel />));
    const decks = [...host.querySelectorAll('.dv-deck:not(.dv-slot)')];
    expect(decks).toHaveLength(2);
    expect(host.querySelectorAll('.dv-slot')).toHaveLength(4);                       // the other four slots, empty [0.59.6]
    const live = host.querySelector('.dv-deck.following')!;
    expect(live.querySelectorAll('canvas')).toHaveLength(2);
    expect(live.textContent).toContain('Test Artist — Night Drive');
    expect(live.textContent).toContain('125.86');
    expect(live.textContent).toContain('♪ Night Drive');
    expect(live.textContent).toContain('3BAND · FROM THE PLAYER');
    expect(decks.find((d) => d !== live)!.textContent).toContain('no track loaded');
  });

  it('shows a beat bar, rekordbox\'s phrases on the waveform, the album art, and a list or a grid of decks [0.37.0]', () => {
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } });
    usePrefs.setState({ deckViewerLayout: 'list' });
    clearDeckArtForTest();
    rememberArtForTest('k2', 'data:image/jpeg;base64,AAAA');
    const beats = Array.from({ length: 64 }, (_, i) => 0.25 + i * 0.5);
    rememberVisualForTest(decodePlayerVisual({ key: 'k2', style: 'mono', entryBytes: 1, data: btoa('\x10\x20\x30'), beats, durationSec: 32.25,
      phrases: { mood: 1, endBeat: 65, list: [{ beat: 1, kind: 1, label: 'Intro 1' }, { beat: 33, kind: 5, label: 'Chorus 1' }] } })!);
    useDeckSync.setState({ snap: snap([deck({ track: { ...deck().track, hasArt: true } })]), snapAt: performance.now(), matches: {}, following: 2 });
    act(() => root.render(<DeckViewerPanel />));
    expect(host.querySelectorAll('.dv-beatbar .dv-b')).toHaveLength(4);
    expect(host.querySelector('.dv-b.one')).toBeTruthy();
    expect((host.querySelector('img.dv-art') as HTMLImageElement).src).toContain('data:image/jpeg');
    expect(host.querySelector('.dv-list')!.classList.contains('grid')).toBe(false);
    act(() => ([...host.querySelectorAll('.tc-follow')].find((e) => e.textContent === 'GRID') as HTMLElement).click());
    expect(usePrefs.getState().deckViewerLayout).toBe('grid');
    expect(host.querySelector('.dv-list')!.classList.contains('grid')).toBe(true);
    expect(host.querySelector('.dv-save')).toBeTruthy();
  });

  it('gives every control specific hover help', () => {
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } });
    useDeckSync.setState({ snap: snap([deck()]), snapAt: performance.now(), matches: {}, following: 0 });
    act(() => root.render(<DeckViewerPanel />));
    expect(adoptButton()).toBeTruthy();
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
    // and with the button ready to adopt
    act(() => useDeckSync.setState({ matches: { 2: { i: 0, score: 1, how: 'linked' } } }));
    expect(adoptButton()!.disabled).toBe(false);
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });
});

describe('DECK VIEWER › ADOPT CUES [0.40.0]', () => {
  const linked = { 2: { i: 0, score: 1, how: 'linked' as const } };
  const show = (d: DjDeck, matches: Record<number, { i: number; score: number; how: 'linked' | 'length' } | null> = linked) => {
    act(() => {
      useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } });
      useDeckSync.setState({ snap: snap([d]), snapAt: performance.now(), matches, following: 2 });
      root.render(<DeckViewerPanel />);
    });
  };

  it('a deck whose track is a set-list song: ADOPT n CUES, saying what it does', () => {
    show(deck());
    const b = adoptButton()!;
    expect(b.textContent).toBe('ADOPT 9 CUES');
    expect(b.disabled).toBe(false);
    expect(helpOf(b)).toMatch(/^Bring this track's 9 rekordbox cues — hot cues A–H and memory points, with the names and colours the DJ gave them — into “Night Drive” as GENERAL cues/);
    expect(helpOf(b)).toContain('The colours are read from the player and may need checking against its screen.');
    show(deck({ track: { ...deck().track, cues: 1, cueSource: 'std' } }), { 2: { i: 0, score: 0.6, how: 'length' } });
    expect(adoptButton()!.textContent).toBe('ADOPT 1 CUE');
    expect(helpOf(adoptButton()!)).toContain('The player sent only its older cue list for this track: hot cues A–C and memory points, without names or colours');
    expect(helpOf(adoptButton()!)).toContain('matched to “Night Drive” by its length only');
  });

  it('disabled, saying why: no match, no cues, no cue list, still sending, the song that is playing', () => {
    const why = (d: DjDeck, m: Parameters<typeof show>[1] = linked) => { show(d, m); const b = adoptButton()!; expect(b.disabled).toBe(true); expect(b.textContent).toBe('ADOPT CUES'); return helpOf(b); };
    expect(why(deck(), {})).toBe('ADOPT CUES brings a track\'s rekordbox cues into its set-list song — not now: this track is not in the set list — LINK it to a song in DECK SYNC first.');
    expect(why(deck({ track: { ...deck().track, cues: 0 } }))).toContain('not now: rekordbox has no hot cues or memory points on this track.');
    expect(why(deck({ track: { ...deck().track, cues: -1, cueSource: '' } }))).toContain('not now: the player sent no cue list for this track');
    expect(why(deck({ track: { ...deck().track, cueState: 'pending' } }))).toContain('not now: the player is still sending the track\'s cues.');
    // never asked (StruKture holds no player number): never "the player sent no cue list" [0.40.0]
    const unasked = why(deck({ track: { ...deck().track, cues: -1, cueSource: '', cueState: '' } }));
    expect(unasked).toContain('not now: StruKture has not asked the player for this track\'s cues: it asks only while it holds a player number');
    expect(unasked).not.toContain('sent no cue list');
    act(() => { setActiveSong('song_Night Drive'); useTransport.setState({ playing: true }); });
    expect(why(deck())).toContain('not now: “Night Drive” is the song that is playing — its cues do not change mid-song');
  });

  it('an older list because the full one did not come in time or is no longer asked, a read that failed: the help says which [0.40.0]', () => {
    show(deck({ track: { ...deck().track, cues: 3, cueSource: 'std', cueUnanswered: ['ext'] } }));
    expect(helpOf(adoptButton()!)).toContain('The player did not send its full cue list in time, only its older one: hot cues A–C and memory points');
    const skipped = deck({ track: { ...deck().track, cues: 3, cueSource: 'std', cueSkipped: ['ext'] } });
    act(() => useDeckSync.setState({ snap: { ...snap([skipped]), devices: [{ player: 2, name: 'CDJ-3000', ip: '192.168.1.22', type: 1, ageMs: 10, cueSkip: [{ tier: 'ext', why: 'silent' }] }] } }));
    expect(helpOf(adoptButton()!)).toContain('This player is no longer asked for its full cue list (no answer on 3 tracks in a row)');
    show(deck({ track: { ...deck().track, cues: -1, cueSource: '', cueError: 'could not reach 192.168.1.22:12523' } }));
    expect(adoptButton()!.disabled).toBe(true);
    expect(helpOf(adoptButton()!)).toContain('not now: the player sent no cue list for this track: its cues could not be read (could not reach 192.168.1.22:12523)');
    expect(helpOf(adoptButton()!)).not.toContain('rekordbox has no hot cues');
  });

  it('nothing for a MIX deck, or from a host too old to say how many cues', () => {
    show(deck({ track: { ...deck().track, cues: undefined, cueSource: undefined, cueState: undefined } }));
    expect(adoptButton()).toBeUndefined();
    show(deck({ player: 21, mix: { songId: 'song_Night Drive', score: 0.9, margin: 0.2, lead: true } }), { 21: { i: 0, score: 0.9, how: 'linked' } });
    expect(adoptButton()).toBeUndefined();
  });

  it('a click lands the cues in the deck\'s song and says so', async () => {
    host0.native = true;
    songDataFor('song_Night Drive').cues = [];
    show(deck());
    // (microtasks only: the host's answer is a resolved promise, and no animation frame runs meanwhile)
    await act(async () => { adoptButton()!.click(); for (let k = 0; k < 50; k++) await Promise.resolve(); });
    expect(songDataFor('song_Night Drive').cues.map((c) => c.name)).toEqual(['MEMORY CUE', 'A · Drop']);
    const done = host.querySelector('.dv-saved[data-help-title="Cues adopted"]')!;
    expect(done.textContent).toBe('✓ ADOPTED');
    expect(helpOf(done)).toMatch(/^ADOPT CUES · "Night Drive" ← player 2's "Night Drive" · 2 added/);
    expect(auditHoverHelp(host)).toEqual([]);
  });
});

describe('DECK VIEWER › each deck\'s show clock [0.59.0]', () => {
  const clock = () => host.querySelector<HTMLElement>('.dv-tc');
  const frame = () => act(() => { pending?.(performance.now()); });
  let pending: FrameRequestCallback | null = null;
  beforeEach(() => {
    pending = null;
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending = cb; return 1; });
    vi.stubGlobal('cancelAnimationFrame', () => { pending = null; });
    useSettings.setState({ set: { ...defaultSettings(), fps: '30', deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } });
    useApp.setState({ songs: [{ ...song('Night Drive'), tcOffset: '01:04:00:00' }], activeSong: 0 });
  });

  it('a deck whose track is a set-list song reads its place in the show\'s timecode; the followed deck says it goes out', () => {
    useDeckSync.setState({ snap: snap([deck({ playing: false, positionSec: 75.5 })]), snapAt: performance.now(), matches: { 2: { i: 0, score: 1, how: 'linked' } }, following: 2 });
    act(() => root.render(<DeckViewerPanel />));
    frame();
    expect(clock()!.querySelector('.dv-tcd')!.textContent).toBe('01:05:15:15');
    expect(clock()!.classList.contains('out')).toBe(true);
    expect(clock()!.textContent).toContain('→ TIMECODE OUT');
    expect(helpOf(clock()!)).toMatch(/this is the clock TIMECODE OUT sends now/);
  });

  it('another deck reads its own clock, not yet going out', () => {
    useDeckSync.setState({ snap: snap([deck({ playing: false, positionSec: 10 })]), snapAt: performance.now(), matches: { 2: { i: 0, score: 1, how: 'linked' } }, following: 0 });
    act(() => root.render(<DeckViewerPanel />));
    frame();
    expect(clock()!.querySelector('.dv-tcd')!.textContent).toBe('01:04:10:00');
    expect(clock()!.classList.contains('out')).toBe(false);
    expect(clock()!.textContent).not.toContain('TIMECODE OUT');
  });

  it('a track that is not in the set list has no show clock', () => {
    useDeckSync.setState({ snap: snap([deck()]), snapAt: performance.now(), matches: {}, following: 0 });
    act(() => root.render(<DeckViewerPanel />));
    frame();
    expect(clock()).toBeNull();
    expect(host.textContent).toContain('not in the set list');
  });
});
