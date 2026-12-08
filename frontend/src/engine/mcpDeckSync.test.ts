/**
 * DECK SYNC over MCP [0.40.0]: get_decks and adopt_cues — visible as every MCP call is (a LOG line, FOLLOW THE MODEL),
 * and refusing what ADOPT CUES refuses.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => true,
  hasNativeFunction: () => true,
  invoke: vi.fn(async (name: string, args: unknown[]) => {
    // DECK FADERS [0.59.11]: the mixer packets captured, asked for with packets
    if (name === 'djLinkSnapshot' && (args[0] as { packets?: unknown })?.packets) {
      return { ok: true, asked: (args[0] as { packets: unknown }).packets, otherPackets: [{ port: 50001, type: 0x39, name: 'DJM-V10', ip: '192.168.1.30', count: 12, ageMs: 40, size: 64, hex: '51 73', firstHex: '51 73', changed: [48, 49] }] };
    }
    if (name !== 'djLinkTrackCues') return { ok: true };
    return {
      ok: true, player: args[0], key: 'k2', state: 'ok', cueState: 'done', source: 'ext', scope: { hotMax: 8, memory: true, names: true, colours: true },
      cues: [{ hot: 1, loop: false, startMs: 61002, name: 'Drop', rgb: '#ff007f', colorId: 0 }, { hot: 0, loop: true, startMs: 30000, endMs: 37742, name: '', rgb: '', colorId: 3 }],
    };
  }),
}));
vi.mock('./libraryStore', async (orig) => ({ ...(await orig<typeof import('./libraryStore')>()), scheduleSongRecordWrite: vi.fn() }));

import { handleMcpRequest, resetFollowReads } from './mcp';
import { resetDeckCuesForTest } from './deckCues';
import { allSongData, E, setActiveSong, songDataFor } from './state';
import { clearHistory } from './notes';
import { useApp, type Song } from '@/store/app';
import { usePrefs } from '@/persist/prefs';
import { defaultSettings, useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { useDeckSync, type DjSnapshot } from './deckSync';
import { useTransport } from './clock';
import { clearLog, log, logEntries } from '@/log/log';
import { hasPanel } from '@/dock/tree';
import type { DjDeck, DjLink } from './deckMatch';

const A = 'song_mcpadoptA01';
const B = 'song_mcpadoptB01';
const xml: DjLink = { title: 'Night Drive', via: 'xml', durationSec: 245, cues: [{ name: 'Drop', start: 61.002, num: 0, type: 0, color: '#ff007f' }, { name: 'Build', start: 90, num: 1, type: 0 }] };
const song = (id: string, name: string, dj?: DjLink): Song => ({ id, name, dur: 245, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: `C:\\Show\\${name}.wav`, jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' }, ...(dj && { dj }) });
const deck = (player: number, trackKey: string): DjDeck => ({
  player, name: 'CDJ-3000', ip: '192.168.1.22', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 1.5, trackBpm: 124, effectiveBpm: 125.86, beat: 1, beatInBar: 1, positionSec: 75.25, positionKnown: true, seenAgeMs: 20, precise: true,
  gridTimed: false, trackLengthSec: 245, playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 30,
  track: { state: 'ok', error: '', sourcePlayer: player, slot: 3, trackType: 1, rekordboxId: 77, title: 'Dark Water', artist: 'Test Artist', album: '', key: '8A', genre: '', durationSec: 245, bpm: 124, beats: 0, firstBeatSec: null, trackKey, cues: 2, cueSource: 'ext', cueState: 'done' },
});
const snap = (decks: DjDeck[]): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'online', message: 'joined as player 4', error: '', joined: true, ourDevice: 4, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks,
});

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = (await handleMcpRequest('tools/call', { name, arguments: args })) as { content: { text: string }[]; isError: boolean };
  return { isError: r.isError, value: r.isError ? r.content[0].text : JSON.parse(r.content[0].text) };
};
const lines = (src: string) => logEntries().filter((e) => e.src === src);
const isOpen = (key: Parameters<typeof hasPanel>[1]) => { const d = useApp.getState().dock; return !!d.floats[key] || hasPanel(d.layout, key); };

beforeEach(() => {
  clearHistory();
  allSongData().clear();
  resetDeckCuesForTest();
  useApp.setState({ songs: [song(A, 'Night Drive', xml), song(B, 'Dark Water')], activeSong: 0, drawer: false, songMenu: -1 });
  useApp.getState().choosePreset('STUDIO');
  usePrefs.setState({ mcpDev: false, mcpFollow: false });
  useSettings.getState().replace({ ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true, trimMs: 0 } });
  useDeckSync.setState({ snap: snap([deck(2, 'k2')]), matches: { 2: { i: 1, score: 1, how: 'linked' } }, following: 2 });
  useTransport.setState({ playing: false });
  songDataFor(A).cues = []; songDataFor(B).cues = [];
  setActiveSong(A);
});

describe('adopt_cues', () => {
  it('from the XML: one mcp line and a cues line ending (mcp); the result names the song and its rekordbox cues', async () => {
    const mcp0 = lines('mcp').length, cues0 = lines('cues').length;
    const r = await call('adopt_cues', { from: 'xml' });
    expect(r.isError).toBe(false);
    expect(r.value).toMatchObject({ songId: A, song: 'Night Drive', active: true, from: 'xml', cueSource: 'xml', changed: true, added: 2, updated: 0, held: 0, heldCues: [] });
    expect(r.value.cues.map((c: { name: string; key: string; color: string | null }) => [c.name, c.key, c.color])).toEqual([['A · Drop', 'hot:A', '#ff007f'], ['B · Build', 'hot:B', null]]);
    expect(r.value.firstCueId).toBe(r.value.cues[0].id);
    expect(lines('mcp')).toHaveLength(mcp0 + 1);
    expect(lines('mcp').at(-1)!.msg).toMatch(/^adopt_cues \{"from":"xml"\} · \d+ ms$/);
    expect(lines('cues')).toHaveLength(cues0 + 1);
    expect(lines('cues').at(-1)!.msg).toBe('ADOPT CUES · "Night Drive" ← the rekordbox XML · 2 added (mcp)');
  });

  it('with FOLLOW on, an adopt into the active song opens CUE SHEET on its first cue', async () => {
    usePrefs.setState({ mcpFollow: true });
    expect(isOpen('cuesheet')).toBe(false);
    const r = await call('adopt_cues', { from: 'xml' });
    await vi.waitFor(() => expect(isOpen('cuesheet')).toBe(true));
    expect(E.cueSel).toBe(r.value.firstCueId);
    expect(isOpen('deckhistory')).toBe(false);
  });

  it('into a song that is not active (the deck\'s): the set list opens on that song, CUE SHEET does not', async () => {
    usePrefs.setState({ mcpFollow: true });
    const r = await call('adopt_cues', { player: 2 });
    expect(r.value).toMatchObject({ songId: B, song: 'Dark Water', active: false, from: 'deck', player: 2, cueSource: 'ext', added: 2 });
    await vi.waitFor(() => expect(useApp.getState().songMenu).toBe(1));
    expect(useApp.getState().drawer).toBe(true);
    expect(isOpen('cuesheet')).toBe(false);
    expect(isOpen('deckhistory')).toBe(false);
    expect(songDataFor(B).cues).toHaveLength(2);
    expect(E.cues).toEqual([]);
  });

  it('with no source named: the best there is (a deck with its full list before the XML)', async () => {
    useDeckSync.setState({ matches: { 2: { i: 0, score: 1, how: 'linked' } } });
    const r = await call('adopt_cues', {});
    expect(r.value).toMatchObject({ songId: A, from: 'deck', player: 2 });
  });

  it('refuses: a player that plays another song, the song that is playing, a bad argument', async () => {
    const other = await call('adopt_cues', { player: 2, song: 'Night Drive' });
    expect(other).toEqual({ isError: true, value: 'player 2 plays "Dark Water", not "Night Drive" — LINK the deck to "Night Drive" in DECK SYNC first' });
    expect(lines('mcp').at(-1)).toMatchObject({ level: 'warn' });
    expect(lines('cues').at(-1)!.msg).toBe('ADOPT CUES · nothing adopted — player 2 plays "Dark Water", not "Night Drive" — LINK the deck to "Night Drive" in DECK SYNC first (mcp)');
    useTransport.setState({ playing: true });
    expect((await call('adopt_cues', { from: 'xml' })).value).toBe('"Night Drive" is the song that is playing — its cues do not change mid-song; adopt after it, or into the next song');
    expect((await call('adopt_cues', { from: 'xml', whilePlaying: true })).value).toMatchObject({ added: 2 });
    expect((await call('adopt_cues', { x: 1 })).value).toBe('unknown argument: x');
    expect((await call('adopt_cues', { from: 'usb' })).value).toBe('from must be "deck" or "xml"');
    expect((await call('adopt_cues', { player: 7 })).value).toBe('no player 7 — get_decks lists the decks');
    expect((await call('adopt_cues', { from: 'deck', song: 'Night Drive' })).value).toBe('no deck on the network plays "Night Drive" — get_decks lists the decks and their songs');
  });
});

describe('get_decks › the mixer packets [0.59.11]', () => {
  it('packets: the capture as the host keeps it — each kind\'s bytes and the offsets that moved; resetPackets starts it again', async () => {
    const r = await call('get_decks', { packets: true });
    expect(r.value.packets).toEqual([expect.objectContaining({ port: 50001, type: 0x39, name: 'DJM-V10', changed: [48, 49] })]);
    expect(r.value.packetsNote).toMatch(/Move one channel fader, then read again/);
    const { invoke } = await import('@/bridge/juce');
    await call('get_decks', { packets: true, resetPackets: true });
    expect(vi.mocked(invoke)).toHaveBeenLastCalledWith('djLinkSnapshot', [{ packets: 'reset' }]);
    expect((await call('get_decks', { resetPackets: true })).value).toMatch(/resetPackets goes with packets: true/);
  });
});

describe('get_decks', () => {
  it('the decks, their tracks and songs, DECK SYNC\'s settings; one deck\'s rekordbox cues with the song time', async () => {
    const r = await call('get_decks');
    expect(r.value.deckSync).toEqual({ on: true, follow: true, mode: 'onair', pitch: true, trimMs: 0, joined: true, message: 'joined as player 4' });
    expect(r.value.following).toBe(2);
    expect(r.value.decks).toEqual([{
      player: 2, label: '2', name: 'CDJ-3000', playing: true, onAir: true, master: true, heard: false, positionSec: 75.25, pitchPercent: 1.5, bpm: 125.86,
      track: { state: 'ok', title: 'Dark Water', artist: 'Test Artist', durationSec: 245, key: '8A', trackKey: 'k2', cues: 2, cueSource: 'ext', cueState: 'done',
        cueSkipped: [], cueUnanswered: [], cueRefused: [], cueError: '', cueWhy: '' },
      song: { songId: B, song: 'Dark Water', index: 1, how: 'linked' },
      // ARM [0.59.10]: the slot's arm — none here
      arm: { next: null, now: null },
      // DECK FADERS [0.59.11]: no fader level from this host — DECK VIEWER shows ON AIR
      fader: null, onAirFromMixer: true,
    }]);
    expect([r.value.arms, r.value.armAuto]).toEqual([[], false]);
    expect(r.value.packets).toBeUndefined();
    expect(r.value.cueSkips).toEqual([]);
    expect(r.value.cues).toBeUndefined();
    useSettings.getState().replace({ ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: true, trimMs: 150 } });
    const c = await call('get_decks', { player: 2, cues: true });
    expect(c.value.cues).toEqual({
      player: 2, source: 'ext', scope: { hotMax: 8, memory: true, names: true, colours: true },
      list: [
        { key: 'hot:A', hot: 'A', loop: false, startSec: 61.002, endSec: null, songTimeSec: 61.152, name: 'Drop', color: '#ff007f' },
        { key: 'memloop:30000', hot: null, loop: true, startSec: 30, endSec: 37.742, songTimeSec: 30.15, name: '', color: null },
      ],
    });
  });

  it('polled again and again: one LOG line counting the calls; DECK VIEWER opens once, never DECK HISTORY or the LOG', async () => {
    resetFollowReads();
    clearLog();
    usePrefs.setState({ mcpFollow: true });
    // the first read opens DECK VIEWER (the panel's opening has a line of its own)
    expect(isOpen('deckviewer')).toBe(false);
    await call('get_decks');
    await vi.waitFor(() => expect(isOpen('deckviewer')).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(isOpen('log')).toBe(false);                                  // a read never opens the LOG [0.41.0]
    // then polling it opens nothing more, and its line counts on where it stands, lines after it or not [0.41.0]
    log('info', 'test', 'polling from here');
    const shown = JSON.stringify(useApp.getState().dock);
    for (let k = 0; k < 3; k++) await call('get_decks');
    await new Promise((r) => setTimeout(r, 20));
    expect(lines('mcp')).toHaveLength(1);
    expect(lines('mcp')[0].msg).toMatch(/^get_decks · \d+ ms ×4$/);
    expect(JSON.stringify(useApp.getState().dock)).toBe(shown);
    expect(isOpen('deckhistory')).toBe(false);
  });

  it('shows a cue read that came back short and the cue lists a player is no longer asked for [0.40.0]', async () => {
    const d = deck(2, 'k2');
    useDeckSync.setState({ snap: { ...snap([{ ...d, track: { ...d.track, cues: -1, cueSource: '', cueSkipped: ['ext', 'std'], cueUnanswered: ['anlz'] } }]),
      devices: [{ player: 2, name: 'CDJ-3000', ip: '192.168.1.22', type: 1, ageMs: 10, cueSkip: [{ tier: 'ext', why: 'silent' }, { tier: 'std', why: 'silent' }] }] } });
    const r = await call('get_decks');
    expect(r.value.decks[0].track).toMatchObject({ cues: null, cueSource: '', cueSkipped: ['ext', 'std'], cueUnanswered: ['anlz'], cueError: '',
      cueWhy: 'the cue tags of its analysis file did not come in time — load the track again to ask again' });
    expect(r.value.cueSkips).toEqual([{ player: 2, name: 'CDJ-3000', lists: [{ tier: 'ext', why: 'silent' }, { tier: 'std', why: 'silent' }] }]);
  });

  it('the lists a player answered "none" to (another reply type) are named, in cueRefused and in cueWhy [0.40.0]', async () => {
    const d = deck(2, 'k2');
    useDeckSync.setState({ snap: snap([{ ...d, track: { ...d.track, cues: -1, cueSource: '', cueRefused: ['ext', 'std', 'anlz'] } }]) });
    const r = await call('get_decks');
    expect(r.value.decks[0].track).toMatchObject({ cues: null, cueRefused: ['ext', 'std', 'anlz'],
      cueWhy: 'it answered “none” to its full cue list, its older cue list and the cue tags of its analysis file (a file rekordbox has not analysed, or a player that does not share them)' });
  });

  it('a track whose cues were never asked says why in cueWhy [0.40.0]', async () => {
    const d = deck(2, 'k2');
    useDeckSync.setState({ snap: snap([{ ...d, track: { ...d.track, cues: -1, cueSource: '', cueState: '' } }]) });
    const r = await call('get_decks');
    expect(r.value.decks[0].track).toMatchObject({ cues: null, cueState: '',
      cueWhy: 'StruKture has not asked the player for this track\'s cues: it asks only while it holds a player number on the Pro DJ Link network and TRACK DETAILS is on (DECK SYNC › NETWORK), and asks them once it does again' });
  });

  it('refuses cues without a player, a player that is not there, an unknown argument', async () => {
    expect((await call('get_decks', { cues: true })).value).toBe('cues needs a player');
    expect((await call('get_decks', { player: 6 })).value).toBe('no player 6 — get_decks lists the decks');
    expect((await call('get_decks', { x: 1 })).value).toBe('unknown argument: x');
  });

  it('DECK SYNC off: only the decks MIX hears, and a note', async () => {
    useSettings.getState().replace({ ...defaultSettings(), deckSync: { ...DECK_SYNC_DEFAULTS, on: false } });
    const r = await call('get_decks');
    expect(r.value.decks).toEqual([]);
    expect(r.value.note).toBe('DECK SYNC is off — switch it on in the DECK SYNC panel');
  });
});
