import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeckSyncPanel } from './DeckSync';
import { useApp, type Song } from '@/store/app';
import { defaultSettings, useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { linkSongToDeck, useDeckSync, type DjSnapshot } from '@/engine/deckSync';
import type { DjDeck } from '@/engine/deckMatch';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import { ABLETON_LINK_DEFAULTS } from '@/settings/abletonLinkConfig';
import { useAbletonLink } from '@/engine/abletonLink';
import { MIX_PLAYER } from '@/engine/deckMatch';

let host: HTMLDivElement;
let root: Root;

const song = (name: string, dur: number, extra: Partial<Song> = {}): Song => ({
  id: `song_${name}`, name, dur, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: `C:\\Show\\${name}.wav`,
  jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' }, ...extra,
});

const deck = (p: Partial<DjDeck> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '192.168.1.22', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 1.5, trackBpm: 124, effectiveBpm: 125.86, beat: 65, beatInBar: 1, positionSec: 75.25, precise: true, gridTimed: false, trackLengthSec: 245,
  playingForMs: 4000, onAirForMs: 4000, statusAgeMs: 30,
  track: { state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: 'Night Drive', artist: 'Test Artist', album: '', key: '8A', genre: '', durationSec: 245, bpm: 124, beats: 500, firstBeatSec: 0.3 },
  ...p,
});

const snap = (decks: DjDeck[]): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'online', message: 'joined as player 4 on Ethernet (192.168.1.50)', error: '', joined: true, ourDevice: 4,
  interfaceIp: '192.168.1.50', interfaceName: 'Ethernet', mixerPresent: true, mixerName: 'DJM-V10', lastPacketAgeMs: 12,
  statusPackets: 100, beatPackets: 40, positionPackets: 900, devices: [], decks,
});

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true } } });
  useApp.setState({
    songs: [song('Night Drive', 245, { dj: { title: 'Night Drive', artist: 'Test Artist', durationSec: 245, via: 'xml', grid: [{ inizio: 0.3, bpm: 124, metro: '4/4', battito: 1 }] } }), song('Other', 198)],
    activeSong: 0,
  });
  useDeckSync.setState({
    snap: snap([deck(), deck({ player: 1, playing: false, onAir: false, master: false, positionSec: 0, track: { ...deck().track, title: 'Unknown Track', rekordboxId: 12, durationSec: 333 } })]),
    matches: { 2: { i: 0, score: 0.97, how: 'title' }, 1: null },
    following: 2,
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('DECK SYNC panel', () => {
  it('shows every deck with its track, timing and song, and the followed deck stands out', () => {
    act(() => root.render(<DeckSyncPanel />));
    const rows = [...host.querySelectorAll('.ds-deck')];
    expect(rows).toHaveLength(2);
    const followed = host.querySelector('.ds-deck.following')!;
    expect(followed.textContent).toContain('Test Artist — Night Drive');
    expect(followed.textContent).toContain('01:15.250 / 04:05.000');
    expect(followed.textContent).toContain('+1.50 %');
    expect(followed.textContent).toContain('POSITION');
    expect(followed.querySelector('.ds-matched')?.textContent).toBe('♪ Night Drive');
    expect(rows.find((r) => r !== followed)!.textContent).toContain('not in the set list');
    expect(host.textContent).toContain('mixer DJM-V10');
  });

  it('lists each song’s rekordbox link', () => {
    act(() => root.render(<DeckSyncPanel />));
    const links = [...host.querySelectorAll('.ds-link-row')].map((r) => r.textContent);
    expect(links[0]).toContain('Test Artist — Night Drive · 04:05 · grid');
    expect(links[1]).toContain('not linked');
  });

  it('LINK moves a deck’s track to the chosen song — a wrong link before does not keep winning', () => {
    useApp.getState().setSongDj(1, { title: 'Other', via: 'deck', deckKeys: ['3:77:245'] });
    linkSongToDeck(0, 2);
    const [a, b] = useApp.getState().songs;
    expect(a.dj?.deckKeys).toContain('3:77:245');
    expect(b.dj?.deckKeys).toEqual([]);
  });

  it('shows a deck heard in the mix as MIX, timed by its sound, with its match and no LINK', () => {
    const mixDeck = deck({ player: MIX_PLAYER, name: 'MIX', ip: '', precise: false, mix: { songId: 'song_Other', score: 0.83, margin: 0.4, lead: true, link: true }, track: { ...deck().track, rekordboxId: 0, slot: 0, title: 'Other', artist: '' } });
    useDeckSync.setState({ snap: snap([mixDeck]), matches: { [MIX_PLAYER]: { i: 1, score: 0.83, how: 'heard' } }, following: MIX_PLAYER });
    act(() => root.render(<DeckSyncPanel />));
    const row = host.querySelector('.ds-deck.following')!;
    expect(row.querySelector('.ds-player')!.textContent).toBe('MIX');
    expect(row.textContent).toContain('MATCH 0.83');
    expect(row.textContent).toContain('HEARD + LINK');
    expect(row.textContent).toContain('♪ Other');
    expect(row.querySelector('select.ds-link')).toBeNull();
  });

  it('has the MIX and Ableton Link sections, Link labelled Enabled / Disabled with the session’s state', () => {
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true, mix: true }, abletonLink: { ...ABLETON_LINK_DEFAULTS, on: true } } });
    useAbletonLink.setState({ state: { built: true, enabled: true, lead: false, startStopSync: false, peers: 2, tempo: 125.5, beat: 9.2, phase: 1.2, quantum: 4, playing: false }, at: performance.now(), error: '' });
    act(() => root.render(<DeckSyncPanel />));
    expect(host.textContent).toContain('LISTEN TO THE MIX');
    expect(host.textContent).toContain('MIX TEST');
    expect(host.textContent).toContain('ABLETON LINK');
    expect(host.textContent).toContain('ENABLED');
    expect(host.textContent).toContain('2 Links · 125.50 BPM');
    expect(host.querySelectorAll('.ds-linkbeat i')).toHaveLength(4);
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true }, abletonLink: { ...ABLETON_LINK_DEFAULTS, on: false } } });
    act(() => root.render(<DeckSyncPanel />));
    expect(host.textContent).toContain('DISABLED');
  });

  it('gives every control specific hover help, the network settings included', () => {
    act(() => root.render(<DeckSyncPanel />));
    const network = [...host.querySelectorAll<HTMLElement>('.tc-follow')].find((el) => el.textContent === 'NETWORK')!;
    act(() => network.click());
    expect(host.querySelector('.ds-net')).not.toBeNull();
    expect(auditHoverHelp(host).map((x) => `${x.help.title}: ${x.help.description}`)).toEqual([]);
  });

  it('PITCH says what follows the pitch and what steps instead — never that everything does [0.40.0]', () => {
    act(() => root.render(<DeckSyncPanel />));
    const pitch = [...host.querySelectorAll<HTMLElement>('.tc-follow')].find((el) => el.textContent === 'PITCH')!;
    const help = pitch.getAttribute('data-help') ?? '';
    expect(help).not.toContain('everything StruKture sends');
    expect(help).toContain('with ROUTING, the apps that follow StruKture and the LTC from this page (Windows)');
    expect(help).toContain('MTC, Art-Net timecode and StruKture’s own LTC on a Mac run at ×1.00 on the Generator and step every few seconds to catch up');
    expect(help).toContain('every output jumps then');
    expect(help).not.toMatch(/switch PITCH off/i);
  });
});
