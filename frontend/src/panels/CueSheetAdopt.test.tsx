import { act, Profiler } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/engine/libraryStore', async (orig) => ({ ...(await orig<typeof import('@/engine/libraryStore')>()), scheduleSongRecordWrite: vi.fn() }));

import { CueSheetExtras, CueSheetPanel } from './CueSheet';
import { useApp, type Song } from '@/store/app';
import { allSongData, E, setActiveSong, songDataFor } from '@/engine/state';
import { clearCueNote } from '@/engine/cues';
import { clearHistory } from '@/engine/notes';
import { useDeckSync, type DjSnapshot } from '@/engine/deckSync';
import { useTransport } from '@/engine/clock';
import { resetDeckCuesForTest } from '@/engine/deckCues';
import { defaultSettings, useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { auditHoverHelp } from '@/shell/hoverHelpContent';
import type { Analysis } from '@/engine/analysis';
import type { DjDeck, DjLink } from '@/engine/deckMatch';

/** CUE SHEET › ADOPT CUES [0.40.0]: the active song's rekordbox cues, from a deck or the rekordbox XML. */
let host: HTMLDivElement;
let root: Root;
let renders = 0;
const SONG = 'song_cueadopt0001';
const xml: DjLink = { title: 'Night Drive', via: 'xml', durationSec: 200, cues: [{ name: 'Drop', start: 61.002, num: 0, type: 0, color: '#ff007f' }, { name: '', start: 30, num: -1, type: 0 }] };
const song = (dj?: DjLink): Song => ({ id: SONG, name: 'Night Drive', dur: 200, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: 'C:\\Show\\Night Drive.wav', jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' }, ...(dj && { dj }) });
const analysis = () => ({ dur: 200, beats: [], downbeats: [], sections: [], events: { KICK: [], SNARE: [], HAT: [] } }) as unknown as Analysis;
const deck = (positionSec = 10): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '192.168.1.22', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec, positionKnown: true, seenAgeMs: 20, precise: true,
  gridTimed: false, trackLengthSec: 200, playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 30,
  track: { state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: 'Night Drive', artist: '', album: '', key: '', genre: '', durationSec: 200, bpm: 124, beats: 0, firstBeatSec: null, trackKey: 'k2', cues: 9, cueSource: 'ext', cueState: 'done' },
});
const snap = (decks: DjDeck[]): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'online', message: '', error: '', joined: true, ourDevice: 4, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks,
});

const adopt = () => [...host.querySelectorAll<HTMLButtonElement>('button.cbtn')].find((b) => b.getAttribute('data-help-title') === 'ADOPT CUES' || /ADOPTED$/.test(b.textContent!));
const helpOf = (el: Element) => el.getAttribute('data-help') ?? '';

function render(dj: DjLink | undefined, deckSyncOn: boolean): void {
  act(() => {
    useApp.setState({ songs: [song(dj)], activeSong: 0, ready: true, cueFilter: null, cueQuery: '' });
    useSettings.setState({ set: { ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: deckSyncOn } } });
    songDataFor(SONG).analysis = analysis();
    setActiveSong(SONG);
    root.render(
      <div className="panel" data-panel-key="cuesheet">
        <Profiler id="extras" onRender={() => { renders++; }}><CueSheetExtras /></Profiler>
        <CueSheetPanel />
      </div>,
    );
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  allSongData().clear();
  clearHistory();
  clearCueNote();
  resetDeckCuesForTest();
  renders = 0;
  useDeckSync.setState({ snap: null, matches: {}, following: 0 });
  useTransport.setState({ playing: false });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  setActiveSong(null);
  allSongData().clear();
  clearCueNote();
  useTransport.setState({ playing: false });
  useSettings.setState({ set: defaultSettings() });
  vi.unstubAllGlobals();
});

describe('CUE SHEET › ADOPT CUES', () => {
  it('hidden while the song has no rekordbox link and DECK SYNC is off', () => {
    render(undefined, false);
    expect(adopt()).toBeUndefined();
  });

  it('a song linked by the rekordbox XML: ready, saying it adopts from the XML; a click brings the cues in', async () => {
    render(xml, false);
    const b = adopt()!;
    expect(b.disabled).toBe(false);
    expect(b.textContent).toBe('ADOPT CUES');
    expect(helpOf(b)).toBe('Bring the DJ\'s rekordbox cues for “Night Drive” in from the rekordbox XML (DECK SYNC › IMPORT REKORDBOX XML) — 2 cues, hot cues A–H and memory points with their names and colours — as GENERAL cues (DECK SYNC › TRIM applied); a loop becomes a cue at its start. Adopting again updates them in place and keeps what you did. One undo.');
    expect(auditHoverHelp(host)).toEqual([]);
    await act(async () => { b.click(); for (let k = 0; k < 20; k++) await Promise.resolve(); });
    expect(E.cues.map((c) => c.name)).toEqual(['MEMORY CUE', 'A · Drop']);
    expect(adopt()!.textContent).toBe('✓ ADOPTED');
    expect(helpOf(adopt()!)).toBe('ADOPT CUES · "Night Drive" ← the rekordbox XML · 2 added');
    expect([...host.querySelectorAll('.cs-name')].map((n) => n.textContent)).toEqual(['MEMORY CUE', 'A · Drop']);
    expect(auditHoverHelp(host)).toEqual([]);
  });

  it('a deck that plays the song with its full cue list comes first', () => {
    render(xml, true);
    act(() => useDeckSync.setState({ snap: snap([deck()]), matches: { 2: { i: 0, score: 1, how: 'linked' } }, following: 2 }));
    expect(helpOf(adopt()!)).toMatch(/^Bring the DJ's rekordbox cues for “Night Drive” in from player 2 — 9 cues, hot cues A–H and memory points/);
    expect(helpOf(adopt()!)).toContain('The colours are read from the player and may need checking against its screen.');
  });

  it('no source: disabled, saying why', () => {
    render(undefined, true);
    const b = adopt()!;
    expect(b.disabled).toBe(true);
    expect(helpOf(b)).toBe('ADOPT CUES brings the DJ\'s rekordbox hot cues and memory points into this song — not now: no deck on the Pro DJ Link network plays “Night Drive”, and the rekordbox XML has no cues for it — load its track on a player (LINK it in DECK SYNC if it is not matched) or IMPORT REKORDBOX XML in DECK SYNC.');
    expect(auditHoverHelp(host)).toEqual([]);
    act(() => useDeckSync.setState({ snap: snap([{ ...deck(), track: { ...deck().track, cueState: 'pending', cues: -1 } }]), matches: { 2: { i: 0, score: 1, how: 'linked' } } }));
    expect(helpOf(adopt()!)).toContain('not now: player 2 plays it and is still sending its cues.');
  });

  it('an older list that came because the full one did not in time says so; a failed read is never "no cues" [0.40.0]', () => {
    render(undefined, true);
    const older = { ...deck(), track: { ...deck().track, cues: 3, cueSource: 'std' as const, cueUnanswered: ['ext' as const] } };
    act(() => useDeckSync.setState({ snap: snap([older]), matches: { 2: { i: 0, score: 1, how: 'linked' } }, following: 2 }));
    expect(helpOf(adopt()!)).toContain('The player did not send its full cue list in time, only its older one: hot cues A–C and memory points, without names or colours. Load the track again to ask again. IMPORT REKORDBOX XML in DECK SYNC for all of them.');
    const failed = { ...deck(), track: { ...deck().track, cues: -1, cueSource: '' as const, cueError: 'could not reach 192.168.1.22:12523' } };
    act(() => useDeckSync.setState({ snap: snap([failed]) }));
    expect(adopt()!.disabled).toBe(true);
    expect(helpOf(adopt()!)).toContain('not now: player 2 plays it but sent no cue list: its cues could not be read (could not reach 192.168.1.22:12523) — load the track again to read them again.');
  });

  it('disabled while the song plays', () => {
    render(xml, false);
    act(() => useTransport.setState({ playing: true }));
    const b = adopt()!;
    expect(b.disabled).toBe(true);
    expect(helpOf(b)).toContain('not now: “Night Drive” is the song that is playing — its cues do not change mid-song; adopt after it, or into the next song.');
    act(() => useTransport.setState({ playing: false }));
    expect(adopt()!.disabled).toBe(false);
  });

  it('a DECK SYNC poll that moves only the playheads re-renders nothing of CUE SHEET\'s bar', () => {
    render(xml, true);
    act(() => useDeckSync.setState({ snap: snap([deck(10)]), matches: { 2: { i: 0, score: 1, how: 'linked' } }, following: 2 }));
    const after = renders;
    for (let k = 1; k <= 5; k++) act(() => useDeckSync.setState({ snap: snap([deck(10 + k * 0.04)]), snapAt: performance.now(), matches: { 2: { i: 0, score: 1, how: 'linked' } } }));
    expect(renders).toBe(after);
    // the deck sending another cue count is news: the button follows it
    act(() => useDeckSync.setState({ snap: snap([{ ...deck(11), track: { ...deck().track, cues: 4 } }]) }));
    expect(renders).toBe(after + 1);
    expect(helpOf(adopt()!)).toContain('— 4 cues,');
  });
});
