/**
 * ADOPT CUES with the desktop host [0.40.0]: the cues land in the song (active or not) as one undo step in it, the LOG
 * says what happened, and everything that must not happen is refused with its reason.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { UnreadableRecord } from './libraryStore';

let hasFn = true;
let reply: unknown = null;
let gate: Promise<void> | null = null;
vi.mock('@/bridge/juce', async (orig) => ({
  ...(await orig<typeof import('@/bridge/juce')>()),
  isNative: () => true,
  hasNativeFunction: () => hasFn,
  invoke: vi.fn(async (name: string) => {
    if (name !== 'djLinkTrackCues') return { ok: true };
    if (gate) await gate;
    return reply;
  }),
}));
let held: UnreadableRecord[] = [];
vi.mock('./libraryStore', async (orig) => ({
  ...(await orig<typeof import('./libraryStore')>()),
  scheduleSongRecordWrite: vi.fn(),
  heldBackFor: vi.fn(() => held),
}));

import { adoptCues, resetDeckCuesForTest } from './deckCues';
import { scheduleSongRecordWrite } from './libraryStore';
import { allSongData, E, setActiveSong, songDataFor, type Cue } from './state';
import { clearHistory, redo, undo, undoDepth } from './notes';
import { clearCueNote, useCueNote } from './cues';
import { useApp, type Song } from '@/store/app';
import { noteDeckCueReads, useDeckSync, type DjSnapshot } from './deckSync';
import { useTransport } from './clock';
import { useProject } from './projectStore';
import { defaultSettings, useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import { defaultTransportApps } from '@/settings/transportPresets';
import { logEntries } from '@/log/log';
import type { DjDeck, DjLink } from './deckMatch';

const A = 'song_adoptA00001';
const B = 'song_adoptB00001';
const xml = (cues: DjLink['cues']): DjLink => ({ title: 'Night Drive', via: 'xml', durationSec: 245, cues });
const song = (id: string, name: string, dj?: DjLink): Song => ({ id, name, dur: 245, bpm: 124, nEv: null, tcOffset: '00:00:00:00', source: `C:\\Show\\${name}.wav`, jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' }, ...(dj && { dj }) });
const XML_CUES: DjLink['cues'] = [{ name: 'Drop', start: 61.002, num: 0, type: 0, color: '#ff007f' }, { name: '', start: 30, num: -1, type: 0 }];

const deck = (player: number, trackKey: string): DjDeck => ({
  player, name: 'CDJ-3000', ip: '192.168.1.22', playing: true, playState: 3, onAir: true, onAirFromMixer: true, master: true, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 10, positionKnown: true, seenAgeMs: 20, precise: true,
  gridTimed: false, trackLengthSec: 245, playingForMs: 1000, onAirForMs: 1000, statusAgeMs: 30,
  track: { state: 'ok', error: '', sourcePlayer: player, slot: 3, trackType: 1, rekordboxId: 77, title: 'Dark Water', artist: '', album: '', key: '', genre: '', durationSec: 245, bpm: 124, beats: 0, firstBeatSec: null, trackKey, cues: 3, cueSource: 'ext', cueState: 'done' },
});
const snap = (decks: DjDeck[]): DjSnapshot => ({
  ok: true, enabled: true, running: true, state: 'online', message: '', error: '', joined: true, ourDevice: 4, interfaceIp: '', interfaceName: '',
  mixerPresent: false, mixerName: '', lastPacketAgeMs: 10, statusPackets: 1, beatPackets: 1, positionPackets: 1, devices: [], decks,
});
const deckReply = (over: Record<string, unknown> = {}) => ({
  ok: true, player: 2, key: 'k2', state: 'ok', cueState: 'done', source: 'ext', scope: { hotMax: 8, memory: true, names: true, colours: true },
  cues: [{ hot: 1, loop: false, startMs: 61002, name: 'Drop', rgb: '#ff007f', colorId: 0 }, { hot: 2, loop: false, startMs: 90000, name: '', rgb: '', colorId: 0 }, { hot: 0, loop: true, startMs: 30000, endMs: 37742, name: '', rgb: '', colorId: 3 }],
  ...over,
});
const cueLines = () => logEntries().filter((e) => e.src === 'cues');
const lastCueLine = () => cueLines().at(-1)!;
const settings0 = defaultSettings();

beforeEach(() => {
  clearHistory();
  allSongData().clear();
  resetDeckCuesForTest();
  clearCueNote();
  hasFn = true; reply = deckReply(); gate = null; held = [];
  vi.mocked(scheduleSongRecordWrite).mockClear();
  useApp.setState({ songs: [song(A, 'Night Drive', xml(XML_CUES)), song(B, 'Dark Water')], activeSong: 0, cueCards: [] });
  useSettings.getState().replace({ ...settings0, deckSync: { ...DECK_SYNC_DEFAULTS, on: true, trimMs: 0 } });
  useDeckSync.setState({ snap: snap([deck(2, 'k2')]), matches: { 2: { i: 1, score: 1, how: 'linked' } }, following: 2 });
  useTransport.setState({ playing: false });
  songDataFor(A).cues = [];
  songDataFor(B).cues = [];
  setActiveSong(A);
  useProject.setState({ dirty: false });
});

afterEach(() => {
  setActiveSong(null);
  allSongData().clear();
  useSettings.getState().replace(defaultSettings());
  useTransport.setState({ playing: false });
});

describe('ADOPT CUES into the active song', () => {
  it('from the rekordbox XML: one undo step, the LOG line, undo and redo', async () => {
    const depth = undoDepth();
    const r = await adoptCues(A, { from: 'xml' });
    expect(r.ok).toBe(true);
    expect(E.cues.map((c) => [c.name, c.t, c.color])).toEqual([['MEMORY CUE', 30, undefined], ['A · Drop', 61.002, '#ff007f']]);
    expect(songDataFor(A).cues).toBe(E.cues);
    expect(undoDepth()).toBe(depth + 1);
    expect(lastCueLine()).toMatchObject({ level: 'info', msg: 'ADOPT CUES · "Night Drive" ← the rekordbox XML · 2 added' });
    expect(useProject.getState().dirty).toBe(true);
    expect(scheduleSongRecordWrite).toHaveBeenCalledWith(A);
    expect(undo()).toBe(true);
    expect(E.cues).toEqual([]);
    expect(logEntries().at(-1)!.msg).toBe('undo · ADOPT CUES · "Night Drive" · 0 left');
    expect(redo()).toBe(true);
    expect(E.cues.map((c) => c.name)).toEqual(['MEMORY CUE', 'A · Drop']);
  });

  it('undo and redo of an adopt keep the numbers a REAPER export gave the cues since [0.40.0 review, 16]', async () => {
    songDataFor(A).cues = E.cues = [{ id: 'mine', t: 5, name: 'Mine', dept: 'lighting', notes: '' }];
    await adoptCues(A, { from: 'xml' });
    // TO REAPER numbers the cues (no undo step)
    E.cues = E.cues.map((c) => (c.src?.kind === 'rb' ? c : { ...c, src: { kind: 'reaper', key: 'm7', name: c.name } }));
    songDataFor(A).cues = E.cues;
    expect(undo()).toBe(true);
    expect(E.cues).toEqual([{ id: 'mine', t: 5, name: 'Mine', dept: 'lighting', notes: '', src: { kind: 'reaper', key: 'm7', name: 'Mine' } }]);
    expect(redo()).toBe(true);
    expect(E.cues.find((c) => c.id === 'mine')!.src).toEqual({ kind: 'reaper', key: 'm7', name: 'Mine' });
  });

  it('says the TRIM it placed the cues with', async () => {
    useSettings.getState().replace({ ...settings0, deckSync: { ...DECK_SYNC_DEFAULTS, on: true, trimMs: -120 } });
    await adoptCues(A, { from: 'xml' });
    expect(lastCueLine().msg).toBe('ADOPT CUES · "Night Drive" ← the rekordbox XML · 2 added · TRIM -120 ms');
    expect(E.cues.find((c) => c.name === 'A · Drop')!.t).toBeCloseTo(60.882, 9);
  });

  it('a re-adopt with nothing new logs "nothing changed" and leaves the project as it was', async () => {
    await adoptCues(A, { from: 'xml' });
    useProject.setState({ dirty: false });
    const depth = undoDepth();
    const r = await adoptCues(A, { from: 'xml' });
    expect(r).toMatchObject({ ok: true, changed: false });
    expect(lastCueLine().msg).toBe('ADOPT CUES · "Night Drive" ← the rekordbox XML · nothing changed — the song already has these 2 cues');
    expect(undoDepth()).toBe(depth);
    expect(useProject.getState().dirty).toBe(false);
  });

  it('a cue rekordbox no longer has is removed, and its card is closed', async () => {
    await adoptCues(A, { from: 'xml' });
    const drop = E.cues.find((c) => c.name === 'A · Drop')!;
    useApp.getState().openCueCard(drop.id);
    E.cueSel = drop.id;
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === A ? { ...x, dj: xml(XML_CUES!.slice(1)) } : x)) }));
    await adoptCues(A, { from: 'xml' });
    expect(E.cues.map((c) => c.name)).toEqual(['MEMORY CUE']);
    expect(useApp.getState().cueCards.some((c) => c.id === drop.id)).toBe(false);
    expect(E.cueSel).toBeNull();
    expect(lastCueLine().msg).toBe('ADOPT CUES · "Night Drive" ← the rekordbox XML · 1 already there, 1 removed (no longer in rekordbox)');
  });

  it('a held cue and a LightAct trigger left at a moved cue\'s old time go into CUE SHEET\'s note, with a warning', async () => {
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === A ? { ...x, dj: xml([{ name: 'Drop', start: 61, num: 0, type: 0 }, { name: 'Build', start: 90, num: 1, type: 0 }]) } : x)) }));
    await adoptCues(A, { from: 'xml' });
    // the user gives A a department; rekordbox then moves both A and B by 2 s
    const a = E.cues.find((c) => c.name === 'A · Drop')!;
    a.dept = 'pyro';
    const [la] = defaultTransportApps().filter((x) => x.preset === 'lightact');
    useSettings.getState().replace({ ...useSettings.getState().set, transportApps: [{ ...la, name: 'LightAct', songCues: { [A]: [{ id: 't1', cue: '83.69.67', at: 90, name: 'B · Build' }] } }] });
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === A ? { ...x, dj: xml([{ name: 'Drop', start: 63, num: 0, type: 0 }, { name: 'Build', start: 92, num: 1, type: 0 }]) } : x)) }));
    const r = await adoptCues(A, { from: 'xml' });
    expect(r.ok && r.plan.held).toBe(1);
    expect(E.cues.find((c) => c.id === a.id)!.t).toBe(61);
    expect(lastCueLine().level).toBe('warn');
    expect(lastCueLine().msg).toBe('ADOPT CUES · "Night Drive" ← the rekordbox XML · 1 updated, 1 held where you placed it (rekordbox moved or renamed it — CUE SHEET\'s note says where)');
    const note = useCueNote.getState().note!;
    expect(note).toMatchObject({ songId: A, warn: true, text: lastCueLine().msg });
    expect(note.lines).toEqual([
      'PYRO · "A · Drop" kept at 1:01.00 — rekordbox now has hot cue A at 1:03.00',
      'LightAct cue trigger 83.69.67 still fires at 1:30.00 — "B · Build" moved to 1:32.00 (Settings › TRANSPORT › LightAct › PER-SONG)',
    ]);
  });

  it('cues adopted before the song\'s own renumber them, and the line says so', async () => {
    const mine: Cue[] = [200, 210, 220].map((t, k) => ({ id: `u${k}`, t, name: `Mine ${k}`, dept: 'lighting', notes: '' }));
    songDataFor(A).cues = mine; setActiveSong(A);
    const nine = Array.from({ length: 9 }, (_, k) => ({ name: '', start: 10 + k * 10, num: -1, type: 0 }));
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === A ? { ...x, dj: xml(nine) } : x)) }));
    await adoptCues(A, { from: 'xml' });
    expect(lastCueLine().msg).toBe('ADOPT CUES · "Night Drive" ← the rekordbox XML · 9 added · cues 01–03 are now 10–12 — export the CSV again for the crew');
    expect(useCueNote.getState().note).toMatchObject({ warn: false, lines: ['cues 01–03 are now 10–12 — export the CSV again for the crew'] });
  });
});

describe('ADOPT CUES into a song that is not active', () => {
  it('from a deck: lands in that song only, its record is written, the undo waits for that song', async () => {
    const r = await adoptCues(B, { from: 'deck', player: 2 });
    expect(r).toMatchObject({ ok: true, active: false, from: 'deck', player: 2, cueSource: 'ext', changed: true });
    expect(songDataFor(B).cues.map((c) => c.name)).toEqual(['MEMORY LOOP', 'A · Drop', 'HOT CUE B']);
    expect(E.cues).toEqual([]);
    expect(scheduleSongRecordWrite).toHaveBeenCalledWith(B);
    expect(lastCueLine().msg).toBe('ADOPT CUES · "Dark Water" ← player 2\'s "Dark Water" · 3 added · colours read from the player — they may need checking against its screen · in "Dark Water" — load it to see them in CUE SHEET');
    expect(undo()).toBe(false);
    expect(songDataFor(B).cues).toHaveLength(3);
    setActiveSong(B);
    expect(undo()).toBe(true);
    expect(songDataFor(B).cues).toEqual([]);
    expect(E.cues).toEqual([]);
  });

  it('an older player\'s list says so, and adds nothing outside A–C', async () => {
    reply = deckReply({ source: 'std', scope: { hotMax: 3, memory: false, names: false, colours: false }, cues: [{ hot: 1, loop: false, startMs: 61000, name: '', rgb: '' }, { hot: 0, loop: false, startMs: 5000, name: '' }] });
    await adoptCues(B, { from: 'deck', player: 2 });
    expect(songDataFor(B).cues.map((c) => c.name)).toEqual(['HOT CUE A']);
    expect(lastCueLine().msg).toBe('ADOPT CUES · "Dark Water" ← player 2\'s "Dark Water" (its older cue list: hot cues A–C and memory points, no names or colours) · 1 added · in "Dark Water" — load it to see them in CUE SHEET');
  });

  it('an older player\'s half-frame times after the XML\'s exact ones: nothing moves, no LightAct warning [0.40.0]', async () => {
    useApp.setState((s) => ({ songs: s.songs.map((x) => (x.id === B ? { ...x, dj: xml([{ name: 'Build', start: 61.002, num: 0, type: 0 }]) } : x)) }));
    await adoptCues(B, { from: 'xml' });
    const before = JSON.stringify(songDataFor(B).cues);
    reply = deckReply({ source: 'std', scope: { hotMax: 3, memory: true, names: false, colours: false }, cues: [{ hot: 1, loop: false, startMs: 61000, name: '', rgb: '' }] });
    const r = await adoptCues(B, { from: 'deck', player: 2 });
    expect(r).toMatchObject({ ok: true, changed: false });
    expect(r.ok && r.plan.moved).toEqual([]);
    expect(JSON.stringify(songDataFor(B).cues)).toBe(before);
    expect(lastCueLine().level).toBe('info');
  });
});

describe('ADOPT CUES refuses', () => {
  const refusal = () => lastCueLine();

  it('a reply for another track', async () => {
    reply = deckReply({ key: 'k-other' });
    expect(await adoptCues(B, { from: 'deck', player: 2 })).toEqual({ ok: false, why: 'player 2 loaded another track while its cues were read — try again' });
    expect(refusal()).toMatchObject({ level: 'warn', msg: 'ADOPT CUES · nothing adopted — player 2 loaded another track while its cues were read — try again' });
    expect(songDataFor(B).cues).toEqual([]);
  });

  it('a host older than the page (no djLinkTrackCues)', async () => {
    hasFn = false;
    expect(await adoptCues(B, { from: 'deck', player: 2 })).toEqual({ ok: false, why: 'this StruKture cannot read cues from the players (its host is older than this page)' });
  });

  it('a deck that plays another song, a player that is not there, a song not in the set', async () => {
    expect(await adoptCues(A, { from: 'deck', player: 2 })).toEqual({ ok: false, why: 'player 2 plays "Dark Water", not "Night Drive" — LINK the deck to "Night Drive" in DECK SYNC first' });
    expect((await adoptCues(B, { from: 'deck', player: 5 })) as { why: string }).toMatchObject({ why: 'player 5 is not on the network' });
    expect((await adoptCues('song_nope', { from: 'xml' })) as { why: string }).toMatchObject({ why: 'no such song in the set list' });
    expect((await adoptCues(B, { from: 'xml' })) as { why: string }).toMatchObject({ why: '"Dark Water" is not linked to the rekordbox XML — IMPORT REKORDBOX XML in DECK SYNC first' });
  });

  it('a held-back song', async () => {
    held = [{ recordPath: 'C:\\Songs\\Dark Water\\song.json', dir: 'C:\\Songs\\Dark Water', name: 'Dark Water', reason: 'locked by another program' }];
    const r = await adoptCues(B, { from: 'deck', player: 2 });
    expect(r.ok).toBe(false);
    expect((r as { why: string }).why).toMatch(/^"Dark Water" is held back — a song\.json in the song library that cannot be read may be its record/);
    expect(refusal().level).toBe('warn');
  });

  it('the song that is playing, unless a model says whilePlaying', async () => {
    useTransport.setState({ playing: true });
    expect(await adoptCues(A, { from: 'xml' })).toEqual({ ok: false, why: '"Night Drive" is the song that is playing — its cues do not change mid-song; adopt after it, or into the next song' });
    expect(E.cues).toEqual([]);
    // another song adopts while this one plays
    expect((await adoptCues(B, { from: 'deck', player: 2 })).ok).toBe(true);
    const r = await adoptCues(A, { from: 'xml' }, 'mcp', { whilePlaying: true });
    expect(r.ok).toBe(true);
    expect(lastCueLine().msg).toMatch(/· 2 added \(mcp\)$/);
  });

  it('a second adopt into the same song while the first one waits for the player', async () => {
    let open!: () => void;
    gate = new Promise<void>((res) => { open = res; });
    const first = adoptCues(B, { from: 'deck', player: 2 });
    expect(await adoptCues(B, { from: 'deck', player: 2 })).toEqual({ ok: false, why: 'ADOPT CUES is already running for "Dark Water"' });
    open();
    expect((await first).ok).toBe(true);
    gate = null;
    expect((await adoptCues(B, { from: 'deck', player: 2 })).ok).toBe(true);
  });

  it('the player still sending the cues, or none at all', async () => {
    reply = deckReply({ cueState: 'pending' });
    expect((await adoptCues(B, { from: 'deck', player: 2 })) as { why: string }).toMatchObject({ why: 'player 2 is still sending the track\'s cues — try again in a moment' });
    reply = deckReply({ source: '' });
    expect((await adoptCues(B, { from: 'deck', player: 2 })) as { why: string }).toMatchObject({ why: 'player 2 sent no cue list for this track' });
    reply = deckReply({ cues: [] });
    expect((await adoptCues(B, { from: 'deck', player: 2 })) as { why: string }).toMatchObject({ why: 'rekordbox has no hot cues or memory points on this track' });
  });

  it('a read that got no list says why when the host knows, and is never "rekordbox has no hot cues" [0.40.0]', async () => {
    reply = deckReply({ source: '', cues: [], error: 'could not reach 192.168.1.22:12523' });
    expect(((await adoptCues(B, { from: 'deck', player: 2 })) as { why: string }).why)
      .toBe('player 2 sent no cue list for this track: its cues could not be read (could not reach 192.168.1.22:12523) — load the track again to read them again');
    reply = deckReply({ source: '', cues: [], unanswered: ['ext', 'std', 'anlz'] });
    expect(((await adoptCues(B, { from: 'deck', player: 2 })) as { why: string }).why)
      .toBe('player 2 sent no cue list for this track: its full cue list, its older cue list and the cue tags of its analysis file did not come in time — load the track again to ask again');
    // every list answered "none" (another reply type): the host's decision, never a silent "sent no cue list"
    reply = deckReply({ source: '', cues: [], refused: ['ext', 'std', 'anlz'] });
    expect(((await adoptCues(B, { from: 'deck', player: 2 })) as { why: string }).why)
      .toBe('player 2 sent no cue list for this track: it answered “none” to its full cue list, its older cue list and the cue tags of its analysis file (a file rekordbox has not analysed, or a player that does not share them)');
    // never asked: StruKture held no player number (listen only, or a player took it) when the cues were due
    reply = deckReply({ cueState: '', source: '', cues: [] });
    expect(((await adoptCues(B, { from: 'deck', player: 2 })) as { why: string }).why)
      .toBe('StruKture has not asked player 2 for this track\'s cues: it asks only while it holds a player number on the Pro DJ Link network and TRACK DETAILS is on (DECK SYNC › NETWORK), and asks them once it does again');
  });

  it('a track that still holds an earlier read\'s list, its re-read dropped (cueState \'\'), adopts that list [0.40.0]', async () => {
    reply = deckReply({ cueState: '', source: 'std', unanswered: ['ext'] });
    const r = await adoptCues(B, { from: 'deck', player: 2 });
    expect(r.ok).toBe(true);
    expect(songDataFor(B).cues).toHaveLength(3);
    expect(lastCueLine().msg).toMatch(/^ADOPT CUES · "Dark Water" ← player 2's "Dark Water" \(its older cue list/);
  });
});

describe('the LOG says what the host decided about the players\' cues [0.40.0]', () => {
  const dev = (cueSkip: { tier: 'ext' | 'std' | 'anlz'; why: 'silent' }[]) => ({ player: 2, name: 'CDJ-3000', ip: '192.168.1.22', type: 1, ageMs: 10, cueSkip });
  const deckLines = () => logEntries().filter((e) => e.src === 'deck sync');

  it('a cue list a player is no longer asked for: once while it lasts, again when it comes back', () => {
    const n0 = deckLines().length;
    const skipped = { devices: [dev([{ tier: 'ext', why: 'silent' }])], decks: [] };
    for (let k = 0; k < 5; k++) noteDeckCueReads(skipped);
    expect(deckLines()).toHaveLength(n0 + 1);
    expect(deckLines().at(-1)).toMatchObject({ level: 'warn', msg: expect.stringMatching(/^player 2 \(CDJ-3000\) is no longer asked for its full cue list \(no answer on 3 tracks in a row\)/) });
    // a media change: the player is asked for everything again — then skipped again later
    noteDeckCueReads({ devices: [dev([])], decks: [] });
    expect(deckLines()).toHaveLength(n0 + 1);
    vi.useFakeTimers({ now: Date.now() + 11000 });
    try {
      noteDeckCueReads(skipped);
      expect(deckLines()).toHaveLength(n0 + 2);
      vi.runOnlyPendingTimers();
    } finally { vi.useRealTimers(); }
  });

  it('a track whose cues were never asked (StruKture gave up its player number): one line while it lasts [0.40.0]', () => {
    const n0 = deckLines().length;
    const unasked = { ...deck(2, 'k-unasked'), track: { ...deck(2, 'k-unasked').track, cues: -1, cueSource: '' as const, cueState: '' as const } };
    noteDeckCueReads({ devices: [], decks: [unasked] });
    noteDeckCueReads({ devices: [], decks: [unasked] });
    expect(deckLines()).toHaveLength(n0 + 1);
    expect(deckLines().at(-1)).toMatchObject({ level: 'info', msg: 'player 2\'s "Dark Water" · StruKture has not asked the player for this track\'s cues: it asks only while it holds a player number on the Pro DJ Link network and TRACK DETAILS is on (DECK SYNC › NETWORK), and asks them once it does again' });
  });

  it('a track whose cues could not be read, or came without the full list in time', () => {
    const n0 = deckLines().length;
    const failed = { ...deck(2, 'k-fail'), track: { ...deck(2, 'k-fail').track, cues: -1, cueSource: '' as const, cueError: 'could not reach 192.168.1.22:12523' } };
    noteDeckCueReads({ devices: [], decks: [failed] });
    noteDeckCueReads({ devices: [], decks: [failed] });
    expect(deckLines()).toHaveLength(n0 + 1);
    expect(deckLines().at(-1)!.msg).toBe('player 2\'s "Dark Water" · no cue list: its cues could not be read (could not reach 192.168.1.22:12523) — load the track again to read them again');
    const late = { ...deck(2, 'k-late'), track: { ...deck(2, 'k-late').track, cues: 3, cueSource: 'std' as const, cueUnanswered: ['ext' as const] } };
    noteDeckCueReads({ devices: [], decks: [late] });
    expect(deckLines().at(-1)!.msg).toMatch(/^player 2's "Dark Water" · its full cue list did not come in time/);
    // every list answered "none" (a file rekordbox has not analysed): one line for the track [0.40.0]
    const none = { ...deck(2, 'k-none'), track: { ...deck(2, 'k-none').track, cues: -1, cueSource: '' as const, cueRefused: ['ext' as const, 'std' as const, 'anlz' as const] } };
    noteDeckCueReads({ devices: [], decks: [none] });
    expect(deckLines().at(-1)!.msg).toBe('player 2\'s "Dark Water" · no cue list: it answered “none” to its full cue list, its older cue list and the cue tags of its analysis file (a file rekordbox has not analysed, or a player that does not share them)');
    // a read in full says nothing
    const n1 = deckLines().length;
    noteDeckCueReads({ devices: [], decks: [deck(2, 'k-ok')] });
    expect(deckLines()).toHaveLength(n1);
  });
});
