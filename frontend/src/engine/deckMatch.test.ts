import { describe, expect, it } from 'vitest';
import { MIX_NEXT_PLAYER, MIX_PLAYER, deckKey, deckLabel, djLinkOf, linkFromDeck, linkFromRekordbox, matchCollection, matchDeckTrack, normTitle, pickDeck, similarity, type DjDeck, type DjTrack, type SongLike } from './deckMatch';
import type { RbTrack } from './rekordboxXml';

const track = (p: Partial<DjTrack> = {}): DjTrack => ({
  state: 'ok', error: '', sourcePlayer: 2, slot: 3, trackType: 1, rekordboxId: 77, title: '', artist: '', album: '', key: '', genre: '',
  durationSec: 0, bpm: 0, beats: 0, firstBeatSec: null, ...p,
});
const deck = (p: Partial<DjDeck> = {}, t: Partial<DjTrack> = {}): DjDeck => ({
  player: 2, name: 'CDJ-3000', ip: '192.168.1.22', playing: true, playState: 3, onAir: false, onAirFromMixer: false, master: false, synced: false,
  pitchPercent: 0, trackBpm: 124, effectiveBpm: 124, beat: 1, beatInBar: 1, positionSec: 0, precise: true, gridTimed: false, trackLengthSec: 245,
  playingForMs: 1000, onAirForMs: null, statusAgeMs: 50, track: track(t), ...p,
});
const songs: SongLike[] = [
  { name: '01 - Night Drive.wav', dur: 245.3 },
  { name: 'Tempo Shift (Original Mix).mp3', dur: 300.1 },
  { name: 'Another Song.aiff', dur: 198 },
];

describe('DECK SYNC matching', () => {
  it('normalises titles the way DJ libraries and file names differ', () => {
    expect(normTitle('01 - Night Drive.wav')).toBe('night drive');
    expect(normTitle('Tempo Shift (Original Mix).mp3')).toBe('tempo shift');
    expect(normTitle('Café Déjà Vu')).toBe('cafe deja vu');
    expect(similarity('night drive', 'night drive')).toBe(1);
    expect(similarity('night drive', 'night drive remix')).toBeGreaterThan(0.7);
    expect(similarity('night drive', 'another song')).toBeLessThan(0.3);
  });

  it('matches a deck by title against the song names', () => {
    expect(matchDeckTrack(deck({}, { title: 'Night Drive', artist: 'Test Artist', durationSec: 245 }), songs)).toMatchObject({ i: 0, how: 'name' });
    expect(matchDeckTrack(deck({}, { title: 'Tempo Shift', durationSec: 300 }), songs)).toMatchObject({ i: 1 });
  });

  it('refuses a title match when the lengths disagree', () => {
    expect(matchDeckTrack(deck({ trackLengthSec: 0 }, { title: 'Night Drive', durationSec: 400 }), songs)).toBeNull();
  });

  it('prefers a linked deck key over everything else', () => {
    const linked: SongLike[] = [...songs.slice(0, 2), { ...songs[2], dj: { title: 'x', via: 'deck', deckKeys: ['3:77:245'] } }];
    const d = deck({}, { title: 'Night Drive', durationSec: 245 });
    expect(deckKey(d)).toBe('3:77:245');
    expect(matchDeckTrack(d, linked)).toMatchObject({ i: 2, how: 'linked', score: 1 });
  });

  it('matches a rekordbox-linked song by its rekordbox title and artist', () => {
    const linked: SongLike[] = [{ name: 'client_file_TC_01000000.wav', dur: 245, dj: { title: 'Night Drive', artist: 'Test Artist', durationSec: 245, via: 'xml' } }, ...songs.slice(1)];
    expect(matchDeckTrack(deck({}, { title: 'Night Drive', artist: 'Test Artist', durationSec: 245, rekordboxId: 9 }), linked)).toMatchObject({ i: 0, how: 'title' });
    // the same title by another artist is another track
    expect(matchDeckTrack(deck({}, { title: 'Night Drive', artist: 'Somebody Else', durationSec: 245, rekordboxId: 9 }), linked)?.how).not.toBe('title');
  });

  it('falls back to the length alone only when the player cannot tell the title and one song fits', () => {
    const d = deck({ trackLengthSec: 198 }, { state: 'unavailable', title: '', rekordboxId: 5, durationSec: 0 });
    expect(matchDeckTrack(d, songs)).toMatchObject({ i: 2, how: 'length' });
    expect(matchDeckTrack(d, [...songs, { name: 'Twin', dur: 198.4 }])).toBeNull();
  });

  it('does not guess between two equally likely songs', () => {
    const twins: SongLike[] = [{ name: 'Night Drive.wav', dur: null }, { name: 'Night Drive.mp3', dur: null }];
    expect(matchDeckTrack(deck({ trackLengthSec: 0 }, { title: 'Night Drive' }), twins)).toBeNull();
  });

  it('skips songs whose audio is missing', () => {
    expect(matchDeckTrack(deck({}, { title: 'Night Drive', durationSec: 245 }), [{ ...songs[0], missing: true }])).toBeNull();
  });
});

describe('DECK SYNC: which deck drives the show', () => {
  const d1 = deck({ player: 1, playing: true, onAir: true, onAirFromMixer: true, onAirForMs: 60000, master: false });
  const d2 = deck({ player: 2, playing: true, onAir: true, onAirFromMixer: true, onAirForMs: 4000, master: true });
  const d3 = deck({ player: 3, playing: false, onAir: false, onAirFromMixer: true });

  it('ON AIR stays on its deck through a blend', () => {
    expect(pickDeck([d1, d2, d3], 'onair', 1, 1)?.player).toBe(1);
  });

  it('ON AIR moves to the newest on-air deck when the followed one leaves the air', () => {
    expect(pickDeck([{ ...d1, onAir: false }, d2, d3], 'onair', 1, 1)?.player).toBe(2);
    expect(pickDeck([d1, d2, d3], 'onair', 1, 0)?.player).toBe(2);
  });

  it('ON AIR without a mixer falls back to the tempo master', () => {
    const noMixer = [d1, d2].map((d) => ({ ...d, onAir: false, onAirFromMixer: false }));
    expect(pickDeck(noMixer, 'onair', 1, 0)?.player).toBe(2);
  });

  it('MASTER and PLAYER', () => {
    expect(pickDeck([d1, d2, d3], 'master', 1, 0)?.player).toBe(2);
    expect(pickDeck([d1, d2, d3], 'player', 3, 0)?.player).toBe(3);
    expect(pickDeck([d1, d2], 'player', 5, 0)).toBeNull();
  });

  const heard = deck({ player: MIX_PLAYER, name: 'MIX', onAir: true, master: true, mix: { songId: 'b', score: 0.81, margin: 0.3, lead: true } }, { rekordboxId: 0, slot: 0, title: 'Tempo Shift' });
  const heard2 = deck({ player: MIX_NEXT_PLAYER, name: 'MIX 2', mix: { songId: 'c', score: 0.6, margin: 0.1, lead: false } }, { rekordboxId: 0, slot: 0 });

  it('MIX follows the song heard leading the mix; ON AIR and MASTER fall back to it with no player loaded', () => {
    expect(pickDeck([d1, d2, heard, heard2], 'mix', 1, 0)?.player).toBe(MIX_PLAYER);
    expect(pickDeck([d1, d2, heard], 'onair', 1, 1)?.player).toBe(1);
    expect(pickDeck([heard, heard2], 'onair', 1, 0)?.player).toBe(MIX_PLAYER);
    expect(pickDeck([heard], 'master', 1, 0)?.player).toBe(MIX_PLAYER);
    expect(pickDeck([heard], 'player', 1, 0)).toBeNull();
    expect([deckLabel(MIX_PLAYER), deckLabel(MIX_NEXT_PLAYER), deckLabel(3)]).toEqual(['MIX', 'MIX 2', '3']);
  });

  it('a deck heard in the mix is its set-list song already — no title to match, no key to link', () => {
    const list: SongLike[] = [{ id: 'a', name: 'Night Drive', dur: 245 }, { id: 'b', name: 'Something Else Entirely', dur: 300 }];
    expect(matchDeckTrack(heard, list)).toEqual({ i: 1, score: 0.81, how: 'heard' });
    expect(matchDeckTrack(heard, [list[0]])).toBeNull();
    expect(deckKey(heard)).toBeNull();
  });
});

describe('DECK SYNC links', () => {
  const rb = (p: Partial<RbTrack>): RbTrack => ({ id: '1', name: '', artist: '', album: '', totalTime: 0, bpm: 0, location: '', path: '', tonality: '', tempos: [], marks: [], ...p });

  it('links set-list songs to a rekordbox collection by path, file name and title', () => {
    const set: SongLike[] = [
      { name: 'Night Drive', dur: 245, source: 'C:\\Users\\dj\\Music\\Night Drive.wav' },
      { name: 'Copy', dur: 300, source: 'E:\\Show\\Tempo Shift.mp3' },
      { name: 'Test Artist - Third One', dur: 200, source: 'E:\\Show\\renamed.wav' },
      { name: 'Unknown', dur: 100, source: 'E:\\Show\\unknown.wav' },
    ];
    const tracks = [
      rb({ id: 'a', name: 'Night Drive', totalTime: 245, path: 'C:\\Users\\dj\\Music\\Night Drive.wav' }),
      rb({ id: 'b', name: 'Tempo Shift', totalTime: 300, path: '/Users/dj/Music/Tempo Shift.mp3' }),
      rb({ id: 'c', name: 'Third One', artist: 'Test Artist', totalTime: 201, path: 'D:\\x.wav' }),
    ];
    const found = matchCollection(set, tracks);
    expect(found.map((m) => [m.i, m.track.id, m.how])).toEqual([[0, 'a', 'path'], [1, 'b', 'file'], [2, 'c', 'title']]);
  });

  it('a link keeps the rekordbox details, cues and grid, and learns deck keys', () => {
    const link = linkFromRekordbox(rb({ id: 'a', name: 'Night Drive', artist: 'Test Artist', totalTime: 245, bpm: 124, tempos: [{ inizio: 0.3, bpm: 124, metro: '4/4', battito: 1 }], marks: [{ name: 'Drop', type: 0, start: 61, end: null, num: 0, color: null }] }));
    expect(link).toMatchObject({ title: 'Night Drive', artist: 'Test Artist', durationSec: 245, rbId: 'a', via: 'xml' });
    expect(link.grid).toHaveLength(1);
    expect(link.cues?.[0]).toMatchObject({ name: 'Drop', start: 61, num: 0 });
    const learned = linkFromDeck(deck({}, { title: 'Night Drive', durationSec: 245 }), link);
    expect(learned.via).toBe('xml');
    expect(learned.deckKeys).toEqual(['3:77:245']);
    expect(linkFromDeck(deck({}, { title: 'Night Drive', durationSec: 245 }), learned).deckKeys).toEqual(['3:77:245']);
  });

  it('a link keeps a rekordbox loop\'s end and a cue\'s colour, for ADOPT CUES [0.40.0]', () => {
    const link = linkFromRekordbox(rb({ id: 'a', name: 'Night Drive', marks: [
      { name: 'Drop', type: 0, start: 61, end: null, num: 0, color: '#ff007f' },
      { name: '', type: 4, start: 30, end: 37.742, num: -1, color: null },
      { name: 'odd', type: 4, start: 40, end: 40, num: -1, color: null },
    ] }));
    expect(link.cues).toEqual([
      { name: 'Drop', start: 61, num: 0, type: 0, color: '#ff007f' },
      { name: '', start: 30, num: -1, type: 4, end: 37.742 },
      { name: 'odd', start: 40, num: -1, type: 4 },
    ]);
    // a stored link comes back the same
    expect(djLinkOf(JSON.parse(JSON.stringify(link)))!.cues).toEqual(link.cues);
  });

  it('a stored cue keeps a good colour and a loop end after its start, nothing else [0.40.0]', () => {
    const clean = djLinkOf({ title: 'T', cues: [
      { name: 'A', start: 10, num: 0, type: 0, color: '#FF007F' },
      { name: 'B', start: 20, num: 1, type: 0, color: 'red' },
      { name: 'L', start: 30, num: -1, type: 4, end: 30 },
      { name: 'M', start: 40, num: -1, type: 4, end: 38 },
      { name: 'N', start: 50, num: -1, type: 4, end: 52, color: '#12345' },
      null,
    ] })!;
    expect(clean.cues).toEqual([
      { name: 'A', start: 10, num: 0, type: 0, color: '#ff007f' },
      { name: 'B', start: 20, num: 1, type: 0 },
      { name: 'L', start: 30, num: -1, type: 4 },
      { name: 'M', start: 40, num: -1, type: 4 },
      { name: 'N', start: 50, num: -1, type: 4, end: 52 },
    ]);
  });

  it('cleans a stored link and drops what is not one', () => {
    expect(djLinkOf(null)).toBeUndefined();
    expect(djLinkOf({ artist: 'no title' })).toBeUndefined();
    const clean = djLinkOf({ title: 'T', via: 'bogus', durationSec: 'x', deckKeys: ['3:1:2', 5], grid: [{ inizio: 0.1, bpm: 120 }, { bpm: 'no' }] })!;
    expect(clean).toEqual({ title: 'T', via: 'deck', deckKeys: ['3:1:2'], grid: [{ inizio: 0.1, bpm: 120, metro: '4/4', battito: 1 }] });
  });
});
