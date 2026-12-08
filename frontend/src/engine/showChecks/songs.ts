/** SHOW CHECK › SONGS — the highlighted song, audio on disk, analysis, the song library's unreadable files. [0.39.0] */
import type { ShowFix } from '../showCheckStore';
import type { CheckDef, ShowCtx, ShowLibrary, ShowSong } from './types';
import { nameList, plural, skip, songSubject, STOP_FIRST, subject } from './util';

/** a network share: its files are not statted (a sleeping NAS can hold the host up) */
const UNC = /^\\\\/;

const activateHint = (id: string) => `activate_song ${JSON.stringify({ song: id })}`;

/** RELINK… for one song: the set list's own Relink audio… (it makes the song the active one). */
const relink = (s: ShowSong): ShowFix => ({
  label: 'RELINK…', act: 'relink', args: { songId: s.id }, disabledWhilePlaying: STOP_FIRST.song,
  help: `Pick the audio file of ${s.name} again — the file dialog opens. The song is analysed again, loaded and made the active one; its notes, keyframes and cues stay.`,
});

/** The set songs an unreadable song.json holds back: nothing of theirs is kept in the song library until it reads. */
const heldBackIds = (lib: ShowLibrary): Set<string> => new Set(lib.unreadable.flatMap((u) => u.songs));

/** LOAD NOW for one song: what a click on it in SET LIST does. `kept`: its analysis goes into the song library. */
const loadNow = (s: ShowSong, kept = true): ShowFix => ({
  label: 'LOAD NOW', act: 'load-song', args: { songId: s.id }, disabledWhilePlaying: STOP_FIRST.song, mcp: activateHint(s.id),
  help: `Load ${s.name} now, as a click on it in SET LIST does: it is analysed once behind the ANALYZING overlay and becomes the active song. ${kept ? 'The analysis is kept for next time.' : 'Its analysis is not kept for next time while a song.json in the song library cannot be read — SHOW CHECK names it.'}`,
});

/**
 * SHOW FOLDER: the folder of an unreadable song.json (or the Songs folder itself) in File Explorer — or, when not even
 * the StruKture home could be found, Settings › MODELS & PROJECT, where it is set.
 */
const showFolder = (u: ShowLibrary['unreadable'][number]): ShowFix => (!u.dir
  ? { label: 'OPEN SETTINGS › MODELS & PROJECT', show: { settings: 'models' }, help: 'Open Settings › MODELS & PROJECT, where the StruKture home folder is set — the song library is its Songs folder, and StruKture could not find it.' }
  : {
    label: 'SHOW FOLDER', act: 'reveal-folder', args: { path: u.dir },
    help: u.root
      ? `Show the Songs folder in File Explorer — ${u.dir}. StruKture cannot read it (${u.reason}): check that the drive is there and that this user may open it.`
      : `Show the folder of the song.json StruKture cannot read in File Explorer — ${u.dir}. Close the program holding it, make it available offline, or put its song.json.bak back as song.json; SHOW CHECK looks again after.`,
  });

/** TIME TO VOICE for one song: LYRICS › ♪ TIME TO VOICE, its words timed to the vocal stem. [0.48.2] */
const timeToVoice = (s: ShowSong): ShowFix => ({
  label: 'TIME TO VOICE', act: 'time-lyrics', args: { songId: s.id }, disabledWhilePlaying: STOP_FIRST.heavy, mcp: `time_lyrics ${JSON.stringify({ song: s.id })}`,
  help: `Time ${s.name}'s lyrics to its vocal stem now, as LYRICS › ♪ TIME TO VOICE does: every word starts where it is sung, one after a pause where the voice comes in (about 15 s). Press CSV WORDS after it, so a lyric visualizer reads the new timing.`,
});

/** What starts the songs by itself (§3.0 autoChase), as the detail names it. */
const follower = (c: ShowCtx): string => (c.tc.chasing && c.tc.deckFollow ? 'FOLLOW' : c.tc.chasing ? 'timecode FOLLOW' : 'DECK SYNC FOLLOW');

export const SONGS_CHECKS: CheckDef[] = [
  {
    // the context computes it first (songs.mismatch): every check that reads E skips while it holds
    id: 'active-song-not-loaded', area: 'SONGS', title: 'The highlighted song is not the song that plays', severity: 'problem', reads: ['songs'],
    gate: (c) => { const a = c.songs.act; return c.songs.ready && !!a && !a.missing && !a.loading; },
    run: (c) => {
      const m = c.songs.mismatch;
      const act = c.songs.act;
      if (!m || !act) return null;
      const B = m.name;
      const A = m.playingName;
      // E holds a set-list song (else nothing: the first activation of the show is the one that failed)
      const held = c.songs.list.some((s) => s.id === c.songs.playingId);
      // a click on the highlighted song itself does nothing (loadSong skips the active index): another song first — or,
      // when it is the only one, a relink to its file, which loads it
      const other = c.songs.list.length > 1;
      const again = other ? `Click another song in SET LIST and then ${B}` : `Relink ${B} to its file (⋯ › Relink audio…)`;
      const againHelp = other ? `click another song and then ${B}` : 'pick Relink audio… and its file';
      // nothing was tried for it (a decode that fails marks the song ⚠ NO AUDIO, which song-no-audio says): no failure to name
      if (m.reason === 'not-loaded' || m.reason === 'no-file') {
        const noFile = m.reason === 'no-file';
        const holds = held ? `the transport still holds ${A}'s audio, lanes and routes. Play now plays ${A} while the screen says ${B}.` : `the transport holds no song — play plays nothing while the screen says ${B}.`;
        const fix: ShowFix = {
          label: 'OPEN IN SET LIST', show: { setList: act.id }, mcp: activateHint(act.id),
          help: noFile ? `Open SET LIST at the ⋯ menu of ${B} — Relink audio… points it at its file and loads it.` : `Open SET LIST at the ⋯ menu of ${B} — ${againHelp} to load it.`,
        };
        return {
          title: `${B} is highlighted, but it is not the song that plays`, reason: m.reason, subjects: [songSubject(act, fix)], fix,
          detail: noFile
            ? `${B} is highlighted in SET LIST, but its audio is not in memory and it has no file to load it from (it was added without a path), so ${holds} Relink it to its file.`
            : `${B} is highlighted in SET LIST, but it was never loaded, so ${holds} ${again} to load it.`,
        };
      }
      const detail = held
        ? `${B}'s audio is loaded but its analysis failed, so play runs ${B}'s music with ${A}'s lanes, routes and timecode. ${again} to analyse it again; the LOG says why it failed.`
        : `${B}'s audio is loaded but its analysis failed, so play runs ${B}'s music without its lanes, routes or timecode. ${again} to analyse it again; the LOG says why it failed.`;
      const fix: ShowFix = {
        label: 'OPEN IN SET LIST', show: { setList: act.id }, mcp: activateHint(act.id),
        help: `Open SET LIST at the ⋯ menu of ${B} — ${againHelp} to load it again; it is analysed once more.`,
      };
      return {
        title: `${B} is highlighted, but it is not the song that plays`, reason: m.reason, detail, subjects: [songSubject(act, fix)], fix,
        also: { label: 'WHY (LOG)', show: { logFilter: 'analysis' }, help: `Open the LOG filtered to the analysis lines — the error says why the analysis of ${B} failed.` },
      };
    },
    // the activation window: decode, then analysis
    graceMs: 5000,
  },
  {
    // ⚠ NO AUDIO (judged after backgroundLoading: prepareRemainingAudio marks songs missing late)
    id: 'song-no-audio', area: 'SONGS', title: 'Songs have no audio', severity: 'problem', reads: ['songs'],
    gate: (c) => c.songs.list.length > 0,
    run: (c) => {
      const gone = c.songs.list.filter((s) => s.missing);
      if (!gone.length) return null;
      const one = gone.length === 1;
      const subjects = gone.map((s) => songSubject(s, relink(s), s.i === c.songs.active ? `${s.name} (highlighted)` : s.name));
      return {
        title: `${plural(gone.length, 'song')} ${one ? 'has' : 'have'} no audio`,
        detail: `${nameList(gone.map((s) => s.name), 3)} cannot be read where the project points (⚠ NO AUDIO in SET LIST). ${one ? 'It cannot play, and FOLLOW skips it, so its' : 'They cannot play, and FOLLOW skips them, so their'} part of the show is silence. ${one ? 'Relink it' : 'Relink each one'} to its file.`,
        subjects, fix: relink(gone[0]),
      };
    },
  },
  {
    // a file that was there when the show opened and is not now: the deep pass's stats (CHECK NOW while stopped), cached between passes
    id: 'song-file-gone', area: 'SONGS', title: 'Song files on disk', severity: 'problem', reads: ['songs', 'library'], needs: ['files'],
    gate: (c) => c.native && c.songs.list.some((s) => !s.missing && !!s.source),
    run: (c) => {
      const files = c.needs.files;
      if (!files.pass) return skip('press CHECK NOW (while the transport is stopped)');
      const gone: ShowSong[] = [];
      let share = 0;
      let unseen = 0;
      for (const s of c.songs.list) {
        if (s.missing || !s.source) continue;
        // every path loadSongAudio tries: one that is there is enough
        const paths = c.library.candidates[s.id]?.length ? c.library.candidates[s.id] : [s.source];
        const local = paths.filter((p) => !UNC.test(p));
        if (local.some((p) => files.exists[p] === true)) continue;
        if (local.length < paths.length) share++;
        else if (local.some((p) => files.exists[p] === undefined)) unseen++;
        else gone.push(s);
      }
      if (!gone.length) {
        if (share) return skip(`${plural(share, 'song')} on a network share ${share === 1 ? 'is' : 'are'} not checked from here`);
        if (unseen) return skip('not every song file was looked at yet — press CHECK NOW again (while the transport is stopped)');
        return null;
      }
      const one = gone.length === 1;
      const lost = gone.filter((s) => !c.songs.data[s.id]?.decoded);
      const held = gone.filter((s) => c.songs.data[s.id]?.decoded);
      const memory = (xs: ShowSong[]) => `${nameList(xs.map((s) => s.name), 3)} still ${xs.length === 1 ? 'plays' : 'play'} from memory until StruKture restarts or releases ${xs.length === 1 ? 'it' : 'them'}.`;
      const onStage = !held.length
        ? 'A song that is not loaded shows NO AUDIO the moment it starts.'
        : !lost.length
          ? memory(held)
          : `${nameList(lost.map((s) => s.name), 3)} ${lost.length === 1 ? 'is not loaded and shows NO AUDIO the moment it starts' : 'are not loaded and show NO AUDIO the moment they start'}; ${memory(held)}`;
      const subjects = gone.map((s) => songSubject(s, relink(s)));
      return {
        severity: lost.length ? 'problem' : 'warning', reason: lost.length ? 'not-loaded' : 'in-memory',
        title: one ? 'The audio file of 1 song is gone' : `The audio files of ${gone.length} songs are gone`,
        detail: `${nameList(gone.map((s) => s.name), 3)}: the ${one ? 'file has' : 'files have'} disappeared since the show opened — a drive unplugged, or the ${one ? 'file' : 'files'} moved. ${onStage} Plug the drive back in, or relink.`,
        subjects, fix: relink(gone[0]),
      };
    },
  },
  {
    // no analysis in memory and none stored in the song library: ANALYZING the first time it starts
    id: 'song-not-analysed', area: 'SONGS', title: 'Songs will analyse when they start', severity: 'warning', reads: ['songs', 'library', 'settings', 'timecode'], needs: ['library'],
    gate: (c) => c.songs.present.length > 0,
    run: (c) => {
      const pending = c.songs.present.filter((s) => !s.analyzing && !c.songs.data[s.id]?.analysed);
      if (!pending.length) return null;
      // the library holds the stored analyses: not read yet, they cannot be told apart
      if (!c.library.scanned && pending.some((s) => s.fingerprint)) return skip('the song library has not been read yet — press CHECK NOW');
      const todo = pending.filter((s) => !c.library.cached[s.id]);
      if (!todo.length) return null;
      const one = todo.length === 1;
      const late = c.tc.autoChase ? ` — ${follower(c)} starts the song late` : '';
      // a song an unreadable song.json holds back gets no song folder: its analysis is not kept (library-unreadable)
      const heldIds = heldBackIds(c.library);
      const held = todo.filter((s) => heldIds.has(s.id));
      const keptNote = !held.length
        ? 'the analysis is kept for next time.'
        : held.length === todo.length
          ? `while a song.json in the song library cannot be read, ${one ? 'its' : 'their'} analysis is not kept for next time — SHOW CHECK names the file.`
          : `the analysis is kept for next time — except ${nameList(held.map((s) => s.name), 3)}'s, while a song.json in the song library cannot be read (SHOW CHECK names the file).`;
      return {
        severity: c.tc.autoChase ? 'problem' : 'warning', reason: c.tc.autoChase ? 'follow' : 'manual',
        title: one ? '1 song will analyse when it starts' : `${todo.length} songs will analyse when they start`,
        detail: `${nameList(todo.map((s) => s.name), 3)} ${one ? 'has' : 'have'} no stored analysis. The first time ${one ? 'it' : 'each'} starts, StruKture analyses it behind the full-screen ANALYZING overlay for several seconds, and KEYFRAMES routes send nothing until it is done${late}. ${one ? 'Load it' : 'Load each one'} once before doors; ${keptNote}`,
        subjects: todo.map((s) => songSubject(s, loadNow(s, !heldIds.has(s.id)))), fix: loadNow(todo[0], !heldIds.has(todo[0].id)),
      };
    },
  },
  {
    // a song.json the scan found but could not read (or the Songs folder itself): the songs whose record it may be get
    // no song folder until it reads — the scan's LOG line has what the computer answered; here, only plain words
    id: 'library-unreadable', area: 'SONGS', title: 'A song.json in the song library cannot be read', severity: 'warning', reads: ['songs', 'library'], needs: ['library'],
    gate: (c) => c.library.unreadable.length > 0,
    run: (c) => {
      const files = c.library.unreadable;
      const heldIds = heldBackIds(c.library);
      const held = c.songs.list.filter((s) => heldIds.has(s.id));
      const root = files.find((u) => u.root);
      const named = files.map((u) => (u.root ? (u.dir ? `the Songs folder itself (${u.dir}) — ${u.reason}` : u.reason) : `${u.path} — ${u.reason}`));
      const oneFile = files.length === 1;
      const holds = held.length
        ? `Until ${oneFile ? 'it' : 'they'} can be read, ${nameList(held.map((s) => s.name), 3)} ${held.length === 1 ? 'gets' : 'get'} no song folder: ${held.length === 1 ? 'its' : 'their'} analysis, AS capture and lyrics are kept for this session only, and Relink audio… that would move ${held.length === 1 ? 'its' : 'their'} record is refused.`
        : root
          ? 'Until it can be read, no song gets a new song folder and no song\'s record is relinked.'
          : `No song of this set waits on ${oneFile ? 'it' : 'them'}, but a song added or relinked whose record ${oneFile ? 'it' : 'they'} may be gets no song folder until ${oneFile ? 'it reads' : 'they read'}.`;
      const subjects = [
        ...files.map((u) => subject('file', u.path || 'songs', u.root ? `Songs folder · ${u.reason}` : `${u.path} · ${u.reason}`, showFolder(u))),
        ...held.map((s) => songSubject(s, showFolder(files.find((u) => u.songs.includes(s.id))!))),
      ];
      return {
        severity: held.length || root ? 'warning' : 'info', reason: root ? 'root' : held.length ? 'holds-songs' : 'no-song',
        title: root ? 'The Songs folder of the song library cannot be read' : oneFile ? 'A song.json in the song library cannot be read' : `${files.length} song.json files in the song library cannot be read`,
        detail: `${named.join('; ')}. ${holds} Close the program holding ${oneFile ? 'it' : 'them'} (a sync or a virus scan), make ${oneFile ? 'it' : 'them'} available offline, or put ${oneFile ? 'its' : 'each'} song.json.bak back as song.json; the LOG has what the computer answered.`,
        subjects, fix: showFolder(root ?? files[0]),
      };
    },
  },
  {
    // [0.48.2] lyrics the forced aligner never timed (the transcriber's own guess) or whose words changed after it: a lyric
    // visualizer and the LYRIC· routes show their words where they were guessed, often a tenth of a second or more off
    id: 'lyrics-not-voice-timed', area: 'SONGS', title: 'Lyrics are not timed to the voice', severity: 'warning', reads: ['songs'],
    gate: (c) => c.songs.list.length > 0,
    run: (c) => {
      const off = c.songs.list.filter((s) => { const t = c.songs.data[s.id]?.lyricTiming; return t === 'untimed' || t === 'edited'; });
      if (!off.length) return null;
      const edited = off.filter((s) => c.songs.data[s.id]?.lyricTiming === 'edited');
      const never = off.filter((s) => c.songs.data[s.id]?.lyricTiming === 'untimed');
      const one = off.length === 1;
      const parts = [
        never.length ? `${nameList(never.map((s) => s.name), 3)} ${never.length === 1 ? 'was' : 'were'} never timed to the voice — the words sit where the transcriber guessed` : '',
        edited.length ? `${nameList(edited.map((s) => s.name), 3)} had words changed after TIME TO VOICE, and the changed words are not timed` : '',
      ].filter(Boolean);
      return {
        reason: never.length ? 'untimed' : 'edited',
        title: one ? `${off[0].name}'s lyrics are not timed to the voice` : `The lyrics of ${off.length} songs are not timed to the voice`,
        detail: `${parts.join('; ')}. A lyric visualizer (LYRICS › CSV WORDS, LYRIC LIVE) and the LYRIC· routes put a word where its timing says, often a tenth of a second or more from where it is sung. ♪ TIME TO VOICE times every word to the vocal stem, about 15 s a song; press CSV WORDS after it.`,
        subjects: off.map((s) => songSubject(s, timeToVoice(s))), fix: timeToVoice(off[0]),
      };
    },
  },
];
