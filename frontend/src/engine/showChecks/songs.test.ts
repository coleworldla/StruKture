import { describe, expect, it } from 'vitest';
import { SONGS_CHECKS } from './songs';
import { engines, fxData, fxSong, FX_SONG_ID, NATIVE_SENTINEL, nativeSentinels, showCtx, type DeepPartial } from './fixtures';
import { isSkip, STOP_FIRST } from './util';
import type { RawFinding, ShowCtx, ShowSong, Skip } from './types';
import { SHOW_ACTIONS, type ShowFix } from '../showCheckStore';
import { SETTINGS_TABS } from '@/settings/settings';
import { PANEL_KEYS } from '@/dock/tree';
import { isGenericHelp } from '@/shell/hoverHelpContent';

/** 0.39.0 SHOW CHECK › SONGS — the highlighted song, audio on disk, analysis (spec §3.2). */
const TARGET_KEYS = ['panel', 'lane', 'cue', 'fromBeat', 'toBeat', 'settings', 'logFilter', 'move', 'route', 'guide', 'setList', 'setListTc', 'unrealRow'];

/** The shape every finding keeps (§6.1): a real detail, SHOUTED buttons with specific help, real targets and actions. */
function expectShape(id: string, f: RawFinding): void {
  expect(f.detail.length, id).toBeGreaterThanOrEqual(40);
  expect(f.detail, id).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  const fixes = [f.fix, f.also, ...(f.subjects ?? []).map((s) => s.fix)].filter((x): x is ShowFix => !!x);
  for (const x of fixes) {
    expect(x.label, id).toBe(x.label.toUpperCase());
    expect(x.help.length, `${id} · ${x.label}`).toBeGreaterThanOrEqual(30);
    expect(isGenericHelp(x.help), `${id} · ${x.label}`).toBe(false);
    expect(!!(x.show || x.act), `${id} · ${x.label}`).toBe(true);
    for (const k of Object.keys(x.show ?? {})) expect(TARGET_KEYS, id).toContain(k);
    if (x.show?.settings) expect(SETTINGS_TABS.map(([v]) => v as string), id).toContain(x.show.settings);
    if (x.show?.panel) expect(PANEL_KEYS, id).toContain(x.show.panel);
    if (x.act) expect(SHOW_ACTIONS, id).toContain(x.act);
    if (x.disabledWhilePlaying !== undefined) expect(x.disabledWhilePlaying.length, id).toBeGreaterThan(0);
  }
}

const def = (id: string) => {
  const d = SONGS_CHECKS.find((x) => x.id === id);
  if (!d) throw new Error(`no check ${id}`);
  return d;
};
/** 'gated' when the gate is false, else what run returns */
const check = (id: string, c: ShowCtx): RawFinding | Skip | null | 'gated' => (def(id).gate(c) ? def(id).run(c) : 'gated');
/** the finding (shape-checked), or a throw */
function finding(id: string, c: ShowCtx): RawFinding {
  const r = check(id, c);
  if (!r || r === 'gated' || isSkip(r)) throw new Error(`${id}: no finding (${JSON.stringify(r)})`);
  expectShape(id, r);
  return r;
}
const why = (id: string, c: ShowCtx): string => {
  const r = check(id, c);
  if (!r || r === 'gated' || !isSkip(r)) throw new Error(`${id}: no skip (${JSON.stringify(r)})`);
  return r.skip;
};
const sev = (id: string, f: RawFinding) => f.severity ?? def(id).severity;
const title = (id: string, f: RawFinding) => f.title ?? def(id).title;

const ONE_SRC = 'C:\\Music\\Song One.wav';
const song = (n: string, over: Partial<ShowSong> = {}): ShowSong => fxSong({ id: `song_${n.toLowerCase()}`, name: `Song ${n}`, source: `C:\\Music\\Song ${n}.wav`, ...over });
const chasing: DeepPartial<ShowCtx> = { tc: { engines: engines({ 1: { on: true, src: 'MTC (MIDI device)', follow: true } }) } };

describe('SHOW CHECK › SONGS', () => {
  it('has the four checks of §3.2, library-unreadable and lyrics-not-voice-timed, with their base severities, each reading its slices', () => {
    expect(SONGS_CHECKS.map((d) => [d.id, d.area, d.severity])).toEqual([
      ['active-song-not-loaded', 'SONGS', 'problem'],
      ['song-no-audio', 'SONGS', 'problem'],
      ['song-file-gone', 'SONGS', 'problem'],
      ['song-not-analysed', 'SONGS', 'warning'],
      ['library-unreadable', 'SONGS', 'warning'],
      ['lyrics-not-voice-timed', 'SONGS', 'warning'],
    ]);
    for (const d of SONGS_CHECKS) expect(d.reads.length, d.id).toBeGreaterThan(0);
    expect(def('song-file-gone').needs).toEqual(['files']);
    expect(def('song-not-analysed').needs).toEqual(['library']);
    expect(def('library-unreadable').needs).toEqual(['library']);
  });

  it('a fresh show finds nothing', () => {
    const c = showCtx();
    for (const d of SONGS_CHECKS) expect(check(d.id, c), d.id).toBe(d.id === 'library-unreadable' ? 'gated' : null);
  });

  it('an empty set list: none of them applies', () => {
    const c = showCtx({ songs: { list: [] } });
    for (const d of SONGS_CHECKS) expect(check(d.id, c), d.id).toBe('gated');
  });

  describe('library-unreadable', () => {
    const LOCKED = 'C:\\StruKture\\Songs\\Song B\\song.json';
    const file = (over: Partial<ShowCtx['library']['unreadable'][number]> = {}) => ({ path: LOCKED, dir: 'C:\\StruKture\\Songs\\Song B', reason: 'locked by another program (a sync or a virus scan)', root: false, songs: ['song_b'], ...over });
    const two = [fxSong(), song('B')];

    it('is not in use while the library reads in full', () => {
      expect(check('library-unreadable', showCtx({ songs: { list: two } }))).toBe('gated');
    });

    it('a song.json holding back a song of the set: a warning naming the file, its reason and the song — SHOW FOLDER opens its folder', () => {
      const f = finding('library-unreadable', showCtx({ songs: { list: two }, library: { unreadable: [file()] } }));
      expect(sev('library-unreadable', f)).toBe('warning');
      expect(title('library-unreadable', f)).toBe('A song.json in the song library cannot be read');
      expect(f.detail).toContain(`${LOCKED} — locked by another program (a sync or a virus scan).`);
      expect(f.detail).toContain('Until it can be read, Song B gets no song folder: its analysis, AS capture and lyrics are kept for this session only, and Relink audio… that would move its record is refused.');
      expect(f.fix).toMatchObject({ label: 'SHOW FOLDER', act: 'reveal-folder', args: { path: 'C:\\StruKture\\Songs\\Song B' } });
      expect(f.subjects?.map((s) => s.id)).toEqual([`file:${LOCKED}`, 'song:song_b']);
      expect(f.subjects?.[1].fix?.args?.path).toBe('C:\\StruKture\\Songs\\Song B');
    });

    it('one that holds back no song of this set is a note; the Songs folder itself is a warning for every song', () => {
      const note = finding('library-unreadable', showCtx({ songs: { list: two }, library: { unreadable: [file({ songs: [] })] } }));
      expect(sev('library-unreadable', note)).toBe('info');
      expect(note.detail).toMatch(/No song of this set waits on it/);
      const root = finding('library-unreadable', showCtx({ songs: { list: two }, library: { unreadable: [file({ path: 'C:\\StruKture\\Songs', dir: 'C:\\StruKture\\Songs', reason: 'access denied', root: true, songs: [] })] } }));
      expect(sev('library-unreadable', root)).toBe('warning');
      expect(title('library-unreadable', root)).toBe('The Songs folder of the song library cannot be read');
      expect(root.detail).toMatch(/^the Songs folder itself \(C:\\StruKture\\Songs\) — access denied\. Until it can be read, no song gets a new song folder/);
      // not even the StruKture home could be found: where it is set
      const home = finding('library-unreadable', showCtx({ songs: { list: two }, library: { unreadable: [file({ path: '', dir: '', reason: 'the StruKture home folder could not be found', root: true, songs: [] })] } }));
      expect(home.detail).toMatch(/^the StruKture home folder could not be found\. /);
      expect(home.fix).toMatchObject({ label: 'OPEN SETTINGS › MODELS & PROJECT', show: { settings: 'models' } });
    });

    it('song-not-analysed does not promise a held-back song that its analysis is kept', () => {
      const f = finding('song-not-analysed', showCtx({ songs: { list: two }, library: { cached: { song_b: false }, unreadable: [file()] } }));
      expect(f.detail).toMatch(/Load it once before doors; while a song\.json in the song library cannot be read, its analysis is not kept for next time — SHOW CHECK names the file\.$/);
      expect(f.fix?.help).toMatch(/Its analysis is not kept for next time while a song\.json in the song library cannot be read/);
      expect(f.fix?.help).not.toMatch(/The analysis is kept for next time/);
    });
  });

  describe('active-song-not-loaded', () => {
    const two = [fxSong(), song('B')];
    const UNLOADED: DeepPartial<ShowCtx> = { songs: { list: two, active: 1, data: { song_b: fxData({ decoded: false, analysed: false }) } } };
    const ANALYSIS: DeepPartial<ShowCtx> = { songs: { list: two, active: 1, data: { song_b: fxData({ analysed: false }) } } };

    it('is not in use while a song decodes or analyses, or when the highlighted song has no audio or still loads', () => {
      expect(check('active-song-not-loaded', showCtx(UNLOADED, { songs: { ready: false } }))).toBe('gated');
      expect(check('active-song-not-loaded', showCtx({ songs: { list: [fxSong(), song('B', { missing: true })], active: 1 } }))).toBe('gated');
      expect(check('active-song-not-loaded', showCtx({ songs: { list: [fxSong(), song('B', { loading: true })], active: 1 } }))).toBe('gated');
    });

    it('never loaded (the show opened with its active song gone): a problem in plain words — no decode failure is named', () => {
      const f = finding('active-song-not-loaded', showCtx(UNLOADED));
      expect(sev('active-song-not-loaded', f)).toBe('problem');
      expect(f.reason).toBe('not-loaded');
      expect(title('active-song-not-loaded', f)).toBe('Song B is highlighted, but it is not the song that plays');
      expect(f.detail).toBe("Song B is highlighted in SET LIST, but it was never loaded, so the transport still holds Song One's audio, lanes and routes. Play now plays Song One while the screen says Song B. Click another song in SET LIST and then Song B to load it.");
      expect(f.detail).not.toMatch(/decod/);
      expect(f.fix).toMatchObject({ label: 'OPEN IN SET LIST', show: { setList: 'song_b' }, mcp: 'activate_song {"song":"song_b"}' });
      expect(f.fix?.act).toBeUndefined();
      // no LOG line says why: nothing failed
      expect(f.also).toBeUndefined();
      expect(f.subjects?.map((s) => [s.id, s.songId])).toEqual([['song:song_b', 'song_b']]);
      expect(def('active-song-not-loaded').graceMs).toBe(5000);
      // no data at all for it is the same as nothing decoded
      expect(finding('active-song-not-loaded', showCtx({ songs: { list: two, active: 1 } })).reason).toBe('not-loaded');
    });

    it('no audio in memory and no file to load it from: relink', () => {
      const f = finding('active-song-not-loaded', showCtx(UNLOADED, { songs: { list: [fxSong(), song('B', { source: '' })] } }));
      expect(f.reason).toBe('no-file');
      expect(f.detail).toBe("Song B is highlighted in SET LIST, but its audio is not in memory and it has no file to load it from (it was added without a path), so the transport still holds Song One's audio, lanes and routes. Play now plays Song One while the screen says Song B. Relink it to its file.");
      expect(f.fix?.help).toMatch(/Relink audio… points it at its file and loads it/);
    });

    it('the analysis failed: the new song\'s music with the previous song\'s lanes, routes and timecode', () => {
      const f = finding('active-song-not-loaded', showCtx(ANALYSIS));
      expect(f.reason).toBe('analysis');
      // a click on the highlighted song does nothing (loadSong skips the active index): another song first
      expect(f.detail).toBe("Song B's audio is loaded but its analysis failed, so play runs Song B's music with Song One's lanes, routes and timecode. Click another song in SET LIST and then Song B to analyse it again; the LOG says why it failed.");
      expect(f.also).toMatchObject({ label: 'WHY (LOG)', show: { logFilter: 'analysis' } });
    });

    it('nothing played before: the transport holds no song; the only song in the set reloads by a relink', () => {
      expect(finding('active-song-not-loaded', showCtx(UNLOADED, { songs: { playingId: null } })).detail).toMatch(/so the transport holds no song — play plays nothing while the screen says Song B\./);
      expect(finding('active-song-not-loaded', showCtx(ANALYSIS, { songs: { playingId: null } })).detail).toMatch(/music without its lanes, routes or timecode\./);
      const only = finding('active-song-not-loaded', showCtx({ songs: { list: [song('B')], active: 0, playingId: null, data: { song_b: fxData({ analysed: false }) } } }));
      expect(only.detail).toMatch(/Relink Song B to its file \(⋯ › Relink audio…\) to analyse it again/);
      expect(only.fix?.help).toMatch(/pick Relink audio… and its file to load it again/);
    });

    it('the first song of an import into an empty set list, still being analysed, is no mismatch (it becomes active after)', () => {
      const importing: DeepPartial<ShowCtx> = { songs: { list: [song('B', { analyzing: true })], active: 0, playingId: null, importing: true, data: { song_b: fxData({ analysed: false }) } } };
      expect(check('active-song-not-loaded', showCtx(importing))).toBeNull();
      // the import over and the song still not active: its analysis failed
      expect(finding('active-song-not-loaded', showCtx(importing, { songs: { importing: false } })).reason).toBe('analysis');
    });

    it('near miss: the highlighted song is the one that plays — an old analysis error (useApp.err) is not read', () => {
      const c = showCtx({ songs: { list: two, active: 1, playingId: 'song_b' } });
      Object.assign(c, { err: 'Error: analysis failed long ago' });
      expect(check('active-song-not-loaded', c)).toBeNull();
    });
  });

  describe('song-no-audio', () => {
    it('one song with ⚠ NO AUDIO: a problem with RELINK… for it, which waits for the transport to stop', () => {
      const f = finding('song-no-audio', showCtx({ songs: { list: [fxSong(), song('B', { missing: true })] } }));
      expect(sev('song-no-audio', f)).toBe('problem');
      expect(title('song-no-audio', f)).toBe('1 song has no audio');
      expect(f.detail).toBe('Song B cannot be read where the project points (⚠ NO AUDIO in SET LIST). It cannot play, and FOLLOW skips it, so its part of the show is silence. Relink it to its file.');
      expect(f.subjects?.map((s) => [s.id, s.label])).toEqual([['song:song_b', 'Song B']]);
      const relink = { label: 'RELINK…', act: 'relink', args: { songId: 'song_b' }, disabledWhilePlaying: STOP_FIRST.song };
      expect(f.fix).toMatchObject(relink);
      expect(f.subjects?.[0].fix).toMatchObject(relink);
      expect(f.fix?.help).toMatch(/Song B/);
    });

    it('several: named up to three, each a subject with its own RELINK…; the highlighted one is marked; the button relinks the first', () => {
      const list = [fxSong(), song('B', { missing: true }), song('C', { missing: true }), song('D', { missing: true }), song('E', { missing: true })];
      const f = finding('song-no-audio', showCtx({ songs: { list, active: 2 } }));
      expect(title('song-no-audio', f)).toBe('4 songs have no audio');
      expect(f.detail).toMatch(/^Song B, Song C, Song D \(\+1 more\) cannot be read where the project points .* They cannot play, and FOLLOW skips them, so their part of the show is silence\. Relink each one to its file\.$/);
      expect(f.subjects?.map((s) => s.label)).toEqual(['Song B', 'Song C (highlighted)', 'Song D', 'Song E']);
      expect(f.subjects?.map((s) => s.fix?.args?.songId)).toEqual(['song_b', 'song_c', 'song_d', 'song_e']);
      expect(f.fix?.args?.songId).toBe('song_b');
    });

    it('near miss: every song has its audio', () => {
      expect(check('song-no-audio', showCtx({ songs: { list: [fxSong(), song('B')] } }))).toBeNull();
    });
  });

  describe('song-file-gone', () => {
    const B_SRC = 'C:\\Music\\Song B.wav';
    const two = [fxSong(), song('B')];

    it('is not in use in the browser, or when no song has a file to look at', () => {
      expect(check('song-file-gone', showCtx({ native: false }))).toBe('gated');
      expect(check('song-file-gone', showCtx({ songs: { list: [fxSong({ missing: true })] } }))).toBe('gated');
      expect(check('song-file-gone', showCtx({ songs: { list: [fxSong({ source: '' })] } }))).toBe('gated');
    });

    it('no file pass yet this project: NOT CHECKED until CHECK NOW', () => {
      expect(why('song-file-gone', showCtx({ needs: { files: { pass: false, exists: {} } } }))).toBe('press CHECK NOW (while the transport is stopped)');
    });

    it('a song not loaded whose file is gone: a problem — it shows NO AUDIO when it starts', () => {
      const f = finding('song-file-gone', showCtx({ songs: { list: two }, needs: { files: { pass: true, exists: { [B_SRC]: false } } } }));
      expect(sev('song-file-gone', f)).toBe('problem');
      expect(title('song-file-gone', f)).toBe('The audio file of 1 song is gone');
      expect(f.detail).toBe('Song B: the file has disappeared since the show opened — a drive unplugged, or the file moved. A song that is not loaded shows NO AUDIO the moment it starts. Plug the drive back in, or relink.');
      expect(f.subjects?.map((s) => s.id)).toEqual(['song:song_b']);
      expect(f.fix).toMatchObject({ label: 'RELINK…', act: 'relink', args: { songId: 'song_b' }, disabledWhilePlaying: STOP_FIRST.song });
    });

    it('a decoded song whose file is gone: a warning — it plays from memory for now', () => {
      const f = finding('song-file-gone', showCtx({ needs: { files: { pass: true, exists: { [ONE_SRC]: false } } } }));
      expect(sev('song-file-gone', f)).toBe('warning');
      expect(f.detail).toMatch(/Song One still plays from memory until StruKture restarts or releases it\. Plug the drive back in, or relink\.$/);
    });

    it('both kinds: a problem naming which show NO AUDIO and which still play', () => {
      const f = finding('song-file-gone', showCtx({ songs: { list: [...two, song('C')] }, needs: { files: { pass: true, exists: { [ONE_SRC]: false, [B_SRC]: false, 'C:\\Music\\Song C.wav': false } } } }));
      expect(sev('song-file-gone', f)).toBe('problem');
      expect(title('song-file-gone', f)).toBe('The audio files of 3 songs are gone');
      expect(f.detail).toBe('Song One, Song B and Song C: the files have disappeared since the show opened — a drive unplugged, or the files moved. Song B and Song C are not loaded and show NO AUDIO the moment they start; Song One still plays from memory until StruKture restarts or releases it. Plug the drive back in, or relink.');
      expect(f.subjects).toHaveLength(3);
      expect(f.fix?.args?.songId).toBe(FX_SONG_ID);
    });

    it('near misses: a file that is there, or another path loading tries (the audio cache, the library) that is', () => {
      expect(check('song-file-gone', showCtx({ songs: { list: two }, needs: { files: { pass: true, exists: { [B_SRC]: true } } } }))).toBeNull();
      const cache = 'C:\\StruKture\\Songs\\B\\audio.wav';
      expect(check('song-file-gone', showCtx({ songs: { list: two }, library: { candidates: { song_b: [B_SRC, cache] } }, needs: { files: { pass: true, exists: { [B_SRC]: false, [cache]: true } } } }))).toBeNull();
      // a song with ⚠ NO AUDIO is song-no-audio's
      expect(check('song-file-gone', showCtx({ songs: { list: [fxSong(), song('B', { missing: true })] }, needs: { files: { pass: true, exists: { [B_SRC]: false } } } }))).toBeNull();
    });

    it('a path not looked at yet is not a gone file: NOT CHECKED until the next pass', () => {
      const cache = 'C:\\StruKture\\Songs\\B\\audio.wav';
      expect(why('song-file-gone', showCtx({ songs: { list: two }, library: { candidates: { song_b: [B_SRC, cache] } }, needs: { files: { pass: true, exists: { [B_SRC]: false } } } })))
        .toBe('not every song file was looked at yet — press CHECK NOW again (while the transport is stopped)');
    });

    it('songs on a network share are not checked from here', () => {
      const nas = '\\\\nas\\music\\Song B.wav';
      expect(why('song-file-gone', showCtx({ songs: { list: [fxSong(), song('B', { source: nas })] } }))).toBe('1 song on a network share is not checked from here');
      // a share among the paths loading tries: not judged either
      expect(why('song-file-gone', showCtx({ songs: { list: two }, library: { candidates: { song_b: [B_SRC, nas] } }, needs: { files: { pass: true, exists: { [B_SRC]: false } } } }))).toMatch(/network share/);
      // a gone local file still shows, whatever is on a share
      const f = finding('song-file-gone', showCtx({ songs: { list: [...two, song('C', { source: '\\\\nas\\music\\Song C.wav' })] }, needs: { files: { pass: true, exists: { [B_SRC]: false } } } }));
      expect(f.subjects?.map((s) => s.id)).toEqual(['song:song_b']);
    });
  });

  describe('song-not-analysed', () => {
    const PENDING: DeepPartial<ShowCtx> = { songs: { list: [fxSong(), song('B')] }, library: { cached: { song_b: false } } };

    it('is not in use without a song that has its audio', () => {
      expect(check('song-not-analysed', showCtx({ songs: { list: [fxSong({ missing: true })] } }))).toBe('gated');
    });

    it('a song with no analysis in memory or in the library: a warning with LOAD NOW, which waits for the transport to stop', () => {
      const f = finding('song-not-analysed', showCtx(PENDING));
      expect(sev('song-not-analysed', f)).toBe('warning');
      expect(title('song-not-analysed', f)).toBe('1 song will analyse when it starts');
      expect(f.detail).toBe('Song B has no stored analysis. The first time it starts, StruKture analyses it behind the full-screen ANALYZING overlay for several seconds, and KEYFRAMES routes send nothing until it is done. Load it once before doors; the analysis is kept for next time.');
      const load = { label: 'LOAD NOW', act: 'load-song', args: { songId: 'song_b' }, disabledWhilePlaying: STOP_FIRST.song, mcp: 'activate_song {"song":"song_b"}' };
      expect(f.fix).toMatchObject(load);
      expect(f.subjects?.map((s) => s.id)).toEqual(['song:song_b']);
      expect(f.subjects?.[0].fix).toMatchObject(load);
    });

    it('a problem while FOLLOW starts the songs: it starts the song late', () => {
      const tc = finding('song-not-analysed', showCtx(PENDING, chasing));
      expect(sev('song-not-analysed', tc)).toBe('problem');
      expect(tc.detail).toMatch(/until it is done — timecode FOLLOW starts the song late\. Load it once before doors/);
      const deck = finding('song-not-analysed', showCtx(PENDING, { ds: { on: true, follow: true } }));
      expect(sev('song-not-analysed', deck)).toBe('problem');
      expect(deck.detail).toMatch(/— DECK SYNC FOLLOW starts the song late\./);
      expect(finding('song-not-analysed', showCtx(PENDING, chasing, { ds: { on: true, follow: true } })).detail).toMatch(/— FOLLOW starts the song late\./);
      expect(sev('song-not-analysed', finding('song-not-analysed', showCtx(PENDING, chasing, { native: false })))).toBe('warning');
    });

    it('several: named, each with its own LOAD NOW; the button loads the first', () => {
      const f = finding('song-not-analysed', showCtx({ songs: { list: [fxSong(), song('B'), song('C'), song('D')] } }));
      expect(title('song-not-analysed', f)).toBe('3 songs will analyse when they start');
      expect(f.detail).toMatch(/^Song B, Song C and Song D have no stored analysis\. The first time each starts, .* Load each one once before doors;/);
      expect(f.subjects?.map((s) => s.fix?.args?.songId)).toEqual(['song_b', 'song_c', 'song_d']);
      expect(f.fix?.args?.songId).toBe('song_b');
    });

    it('the song library not read yet: NOT CHECKED until CHECK NOW reads it', () => {
      expect(why('song-not-analysed', showCtx(PENDING, { library: { scanned: false } }))).toBe('the song library has not been read yet — press CHECK NOW');
      // a song without a fingerprint has no library record to wait for
      expect(finding('song-not-analysed', showCtx({ songs: { list: [fxSong(), song('B', { fingerprint: false })] }, library: { scanned: false } })).subjects?.map((s) => s.id)).toEqual(['song:song_b']);
      // nothing waits on the library when every song is analysed in memory
      expect(check('song-not-analysed', showCtx({ library: { scanned: false } }))).toBeNull();
    });

    it('near misses: a stored analysis in the library, one in memory, one running now, or no audio (song-no-audio\'s)', () => {
      expect(check('song-not-analysed', showCtx(PENDING, { library: { cached: { song_b: true } } }))).toBeNull();
      expect(check('song-not-analysed', showCtx(PENDING, { songs: { data: { song_b: fxData() } } }))).toBeNull();
      expect(check('song-not-analysed', showCtx({ songs: { list: [fxSong(), song('B', { analyzing: true })] } }))).toBeNull();
      expect(check('song-not-analysed', showCtx({ songs: { list: [fxSong(), song('B', { missing: true })] } }))).toBeNull();
    });
  });

  it('no text the host wrote reaches a finding', () => {
    const two = [fxSong(), song('B')];
    const cases: [string, DeepPartial<ShowCtx>][] = [
      ['active-song-not-loaded', { songs: { list: two, active: 1, data: { song_b: fxData({ analysed: false }) } } }],
      ['song-no-audio', { songs: { list: [fxSong(), song('B', { missing: true })] } }],
      ['song-file-gone', { songs: { list: two }, needs: { files: { pass: true, exists: { 'C:\\Music\\Song B.wav': false } } } }],
      ['song-not-analysed', { songs: { list: two }, ...chasing }],
      // the reason is StruKture's own words for the error: the computer's text is in the LOG only
      ['library-unreadable', { songs: { list: two }, library: { unreadable: [{ path: 'C:\\S\\Song B\\song.json', dir: 'C:\\S\\Song B', reason: 'access denied', root: false, songs: ['song_b'] }] } }],
    ];
    for (const [id, over] of cases) {
      const f = finding(id, showCtx(nativeSentinels(), over));
      expect(JSON.stringify(f), id).not.toContain(NATIVE_SENTINEL);
    }
  });
});

describe('lyrics-not-voice-timed [0.48.2]', () => {
  const B = song('B'); const C = song('C'); const D = song('D');
  const ctx = (timing: Record<string, 'timed' | 'edited' | 'untimed' | null>) => showCtx({
    songs: { list: [fxSong(), B, C, D], data: Object.fromEntries([[FX_SONG_ID, fxData({ lyricTiming: timing[FX_SONG_ID] ?? null, lyricLines: timing[FX_SONG_ID] ? 30 : 0 })], ...[B, C, D].map((s) => [s.id, fxData({ lyricTiming: timing[s.id] ?? null, lyricLines: timing[s.id] ? 20 : 0 })])]) },
  });

  it('nothing when every song with lyrics is timed to the voice, or has none', () => {
    expect(check('lyrics-not-voice-timed', ctx({ [FX_SONG_ID]: 'timed', song_b: null }))).toBeNull();
  });

  it('names the songs never timed and the ones changed since, with TIME TO VOICE for each (and time_lyrics for a model)', () => {
    const f = finding('lyrics-not-voice-timed', ctx({ [FX_SONG_ID]: 'timed', song_b: 'untimed', song_c: 'edited', song_d: 'untimed' }));
    expect([f.title, f.reason]).toEqual(['The lyrics of 3 songs are not timed to the voice', 'untimed']);
    expect(f.detail).toContain('Song B and Song D were never timed to the voice');
    expect(f.detail).toContain('Song C had words changed after TIME TO VOICE');
    expect(f.subjects!.map((s) => s.fix?.args?.songId)).toEqual(['song_b', 'song_c', 'song_d']);
    expect([f.fix!.label, f.fix!.act, f.fix!.disabledWhilePlaying, f.fix!.mcp]).toEqual(['TIME TO VOICE', 'time-lyrics', STOP_FIRST.heavy, 'time_lyrics {"song":"song_b"}']);
    const one = finding('lyrics-not-voice-timed', ctx({ song_c: 'edited' }));
    expect([one.title, one.reason]).toEqual(["Song C's lyrics are not timed to the voice", 'edited']);
  });
});
