import { useEffect, useState, type ChangeEvent } from 'react';
import { useApp, type Song } from '@/store/app';
import { fmtShort, normalizeTc } from '@/time/smpte';
import { log } from '@/log/log';
import { activateSong, addAndAnalyze, addFromLibrary, decodeSong, fingerprintBytes, loadSong, readSongTimecode, relinkSong, removeSong, setSongChannel } from '@/engine/songs';
import { cancelImports, isAudioName, queueImports, useImport } from '@/engine/importQueue';
import { fs } from '@/persist/fs';
import { applySetlistOrder } from '@/engine/setlistOrder';
import { pickPath } from '@/settings/devices';
import { setDecoded, SONG_CHANNELS, songChannel } from '@/engine/channel';
import { stemsStale } from '@/engine/stems';
import { createStems, extractMidi, revealSongFolder } from '@/engine/jobs';
import { libraryIndex, useLibrary, type LibraryEntry } from '@/engine/libraryStore';
import { E, songDataFor } from '@/engine/state';
import { invoke, isNative } from '@/bridge/juce';
import { cueFrom, generateCues, useCues } from '@/engine/cues';
import { usePrefs } from '@/persist/prefs';
import { isReaperCsv } from '@/engine/reaper';
import { exportReaperFor, importReaperFile, pickReaperImport } from '@/engine/reaperImport';
import { openAbletonFile, openAbletonSetFile, pickAbletonImport, pickAbletonSet } from '@/engine/abletonStore';
import { standbySongHelp } from '@/engine/standbyPolicy';
import { StandbyGuard, useLiveHost, useStandby } from './StandbyGuard';
import { FillerRow } from './FillerRow';
import { addFiller } from '@/engine/fillerEdits';

const AUDIO_FILTER = '*.wav;*.mp3;*.flac;*.aif;*.aiff;*.ogg;*.m4a';

/** `C:\\in\\Song.wav` → `Song` */
const stem = (n: string) => n.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');

/** Where a song is in the set list now, -1 when it left: what waited never goes by the row it had. */
const rowOf = (id: string) => useApp.getState().songs.findIndex((s) => s.id === id);

/** Set-list "Generate cues": activate the song first when it is not the loaded one. */
async function generateCuesFor(i: number) {
  const app = useApp.getState();
  const song = app.songs[i];
  if (!song) return;
  if (app.activeSong !== i || !app.ready || E.songId !== song.id) await activateSong(i);
  // the cues go to the loaded song: not to another one (or a filler) picked meanwhile, nor to the one before when this has no audio
  if (E.songId !== song.id) { log('warn', 'cues', `"${song.name}" · no cues generated — it is not the loaded song`); return; }
  if (!useApp.getState().ready || !generateCues()) return;
  useApp.getState().setJob(rowOf(song.id), 'cues', 'DONE');
}

/** Relink audio…: native file picker, or a browser file input for the same song. */
export async function relinkFor(i: number) {
  const song = useApp.getState().songs[i];
  if (!song) return;
  if (isNative()) {
    try {
      const r = await invoke<string>('pickFile', [`Relink audio for "${song.name}"`, AUDIO_FILTER, song.source || usePrefs.getState().home]);
      const path = typeof r === 'string' ? r.trim() : '';
      if (path) await relinkSong(rowOf(song.id), path);
    } catch (e) { log('warn', 'set list', `relink · ${(e as Error).message}`); }
    return;
  }
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'audio/*';
  input.onchange = async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    try {
      const bytes = await f.arrayBuffer();
      const buffer = await decodeSong(bytes.slice(0));
      const fp = await fingerprintBytes(bytes, buffer.duration);
      const row = rowOf(song.id);
      if (row < 0) { log('warn', 'set list', `"${song.name}" · not relinked — it left the set while the file was read`); return; }
      const d = songDataFor(song.id);
      setDecoded(d, buffer);
      d.analysis = null;
      if (song.fingerprint && song.fingerprint.sha256 !== fp.sha256) log('warn', 'set list', `"${song.name}" · the relinked file has different audio — work kept`);
      useApp.getState().updateSong(row, { source: URL.createObjectURL(f), fingerprint: song.fingerprint || fp, missing: false, dur: buffer.duration });
      await activateSong(row, { again: true });
    } catch (e) { log('error', 'set list', `relink · ${(e as Error).message}`); }
  };
  input.click();
}

const JOB_FG: Record<string, string> = { 'DONE': '#6ee7b7', 'RUNNING…': '#ffc94d', '—': '#575d6d' };

function SongRow({ sg, i }: { sg: Song; i: number }) {
  const active = useApp((s) => s.activeSong === i);
  const ready = useApp((s) => s.ready);
  const menuOpen = useApp((s) => s.songMenu === i);
  const tcEdit = useApp((s) => s.tcEditSong === i);
  const over = useApp((s) => s.songDragOver === i);
  const setSongMenu = useApp((s) => s.setSongMenu);
  const setTcEditSong = useApp((s) => s.setTcEditSong);
  const setSongDragOver = useApp((s) => s.setSongDragOver);
  const reorderSong = useApp((s) => s.reorderSong);
  const setSongTcOffset = useApp((s) => s.setSongTcOffset);
  const [tcDraft, setTcDraft] = useState<string | null>(null);
  // a file dragged from the desktop over this row: a REAPER file dropped here goes into this song [0.40.0]
  const [fileOver, setFileOver] = useState(false);
  // the REAPER cue count of the ⋯ menu follows cue edits
  useCues((s) => s.rev);
  // BACKUP [0.43.0]: on a STANDBY the LIVE computer picks the song (the drawer's guard stops the click)
  const standby = useStandby();
  const liveHost = useLiveHost();

  const commitTc = (raw: string) => {
    const v = normalizeTc(raw);
    setSongTcOffset(i, v);
    setTcDraft(null);
    log('info', 'set list', `${sg.name} · TC offset → ${v}`);
  };

  const missing = !!sg.missing;
  const loading = !!sg.loading;
  const jobs = { ...sg.jobs, analyze: (active && ready ? 'DONE' : sg.bpm != null ? 'DONE' : sg.jobs.analyze) as Song['jobs']['analyze'] };
  const data = songDataFor(sg.id);
  // Job flags are session-only; saved stem files survive project/library reloads and lazy audio decoding.
  const hasStems = Object.values(data.stems?.files ?? {}).some((file) => !!file.path?.trim());
  const stemStatus = jobs.stems === 'RUNNING…' ? jobs.stems
    : stemsStale(sg, data) ? 'REDO · CHANNEL' : hasStems ? 'DONE' : jobs.stems;
  const tcSide = songChannel(sg) === 'left' ? 'right channel' : songChannel(sg) === 'right' ? 'left channel' : 'left or right channel';
  const relinkHelp = 'Pick the audio file for this song again. A file with different audio is accepted with a warning; notes, keyframes and cues are kept, and the song is analysed again and loaded.';
  const reaperCues = data.cues.filter((c) => cueFrom(c) === 'reaper').length;
  const abletonCues = data.cues.filter((c) => cueFrom(c) === 'ableton').length;
  const actions = [
    ...(loading ? [{ icon: '◌', name: 'Decoding audio', status: 'LOADING…', iconFg: '#7dd8ff', stFg: '#7dd8ff', help: 'This song’s audio is being decoded. Clicking loads the song, so its analysis fills every panel once the audio is ready.', run: () => loadSong(i) }] : []),
    ...(missing ? [{ icon: '⚠', name: 'Relink audio…', status: 'NO AUDIO', iconFg: '#ffc94d', stFg: '#ffc94d', help: `The audio file of ${sg.name} was not found. ${relinkHelp}`, run: () => { void relinkFor(i); } }] : []),
    { icon: '◫', name: 'Create stems', status: stemStatus, iconFg: '#8a90a0', ...(stemStatus === 'REDO · CHANNEL' ? { stFg: '#ffc94d' } : {}), help: `Separate ${sg.name}${songChannel(sg) !== 'stereo' ? ' (its music channel only)' : ''} into stems with the Demucs engine from Settings › MODELS & PROJECT, saved in the song’s Stems folder. Load the song first; without the engine, stems are derived from the analysis.`, run: () => { if (jobs.stems !== 'RUNNING…') void createStems(i); } },
    { icon: '◉', name: 'Analyze', status: jobs.analyze, iconFg: '#8a90a0', help: active ? 'This song is loaded — its analysis is already in every panel.' : `Load ${sg.name}; it is analysed if it has no analysis yet, then beats, sections and lanes fill every panel.`, run: () => { if (!active) loadSong(i); } },
    { icon: '♪', name: 'Extract MIDI', status: jobs.midi, iconFg: '#8a90a0', help: 'Write a .mid of the analysis — tempo map, bass notes and KICK / SNARE / HAT hits on the MIDI panel’s channels — into the song’s Midi folder (a save dialog when the song has no fingerprint). Needs an analysis.', run: () => { if (jobs.midi !== 'RUNNING…') void extractMidi(i); } },
    { icon: '⚑', name: 'Generate cues', status: jobs.cues, iconFg: '#8a90a0', help: `Load ${sg.name} if needed, then run CUE SHEET › GENERATE — VIDEO at 0:00, LIGHTING at every section, PYRO at the peak section, an AUDIO outro fade. Cues you placed stay.`, run: () => { void generateCuesFor(i); } },
    // the REAPER round trip [0.40.0]: never loads the song, and refuses the one that is playing
    { icon: '⇣', name: 'Import from REAPER…', status: reaperCues ? `${reaperCues} cues` : '', iconFg: '#8a90a0', stFg: '#7dd8ff', help: `Pick a REAPER project (.rpp), a marker / region CSV from REAPER's Region/Marker Manager (Minutes:Seconds or Hours:Minutes:Seconds:Frames) or a .mid, and bring it into ${sg.name}: markers become cues, regions become its sections. Importing the same file again updates those cues instead of adding copies; cues you placed, and cues you named or gave a department or notes, stay. Not while ${sg.name} is the song playing. One undo step. Dropping the file on this row does the same.`, run: () => { void pickReaperImport(sg.id); } },
    // Ableton Live Sets [0.53.0]: loads the song first (its analysis places the sections, notes and lanes)
    { icon: '⇣', name: 'Import from Ableton Live…', status: abletonCues ? `${abletonCues} cues` : '', iconFg: '#8a90a0', stFg: '#7dd8ff', help: `Pick the Ableton Live Set (.als) ${sg.name} was bounced from, and bring in the part of the set it is: its tempo as the tempo map, the named clips of the set's arrangement track as its sections, the locators inside it as cues, its TC offset from where it sits in the set (for Live's LTC), the MIDI tracks' notes as SIGNAL NOTES and the automation as KEYFRAMES lanes. The song starts at the locator its name matches (or the one you pick). A dialog shows what each part brings before anything changes; ${sg.name} is loaded first. Not while it is the song playing. One undo step. Dropping the .als on this row does the same.`, run: () => { void pickAbletonImport(sg.id); } },
    { icon: '⇡', name: 'Export for REAPER', status: '', iconFg: '#8a90a0', help: `Write ${sg.name}'s cues as REAPER markers and its sections as regions — a REAPER project (.rpp) with the song's audio at 0:00 and its tempo, a marker / region CSV and a .mid — into the song's Reaper folder, then show the folder. With no library folder yet, it asks where to save.`, run: () => { void exportReaperFor(sg.id); } },
    { icon: '◷', name: 'Set TC offset', status: sg.tcOffset, iconFg: '#7dd8ff', stFg: sg.tcOffset !== '00:00:00:00' ? '#7dd8ff' : '#575d6d', help: `${tcEdit ? 'Hide' : 'Show'} the TC OFFSET field — the show-clock time (HH:MM:SS:FF) at the song’s first sample, used for its SMPTE readouts and to follow incoming timecode.`, run: () => setTcEditSong(tcEdit ? -1 : i) },
    { icon: '⏱', name: 'Read timecode (LTC)', status: songChannel(sg) === 'left' ? 'from R' : songChannel(sg) === 'right' ? 'from L' : 'L or R', iconFg: '#7dd8ff', stFg: '#575d6d', help: `Decode the LTC on the ${tcSide} in the first 20 s and set the TC offset to the show-clock time at the song’s first sample. The LOG warns when its frame rate differs from Settings › TIMECODE.`, run: () => { void readSongTimecode(i); } },
    ...(isNative() ? [{ icon: '📁', name: 'Reveal folder', status: '', iconFg: '#8a90a0', help: 'Show the song’s library folder in File Explorer — its own folder under Songs in the StruKture home, where its stems and MIDI go — or the folder a stem job wrote to.', run: () => { void revealSongFolder(i); } }, ...(missing ? [] : [{ icon: '⇄', name: 'Relink audio…', status: '', iconFg: '#8a90a0', help: relinkHelp, run: () => { void relinkFor(i); } }])] : []),
    { icon: '✕', name: 'Remove from set', status: '', iconFg: '#f36f7c', help: sg.fingerprint ? `Take ${sg.name} out of this set, with no confirmation, once its work is written to the song library — + FROM LIBRARY brings it back. When the library cannot keep it (a song.json it cannot read may be this song’s), ${sg.name} stays in the set and the LOG says why.` : `Take ${sg.name} out of this set at once, with no confirmation. It has no fingerprint, so its work is not kept in the song library.`, run: () => { void removeSong(i); } },
  ];

  const sub = `${loading ? 'decoding · ' : ''}${sg.bpm ? sg.bpm + ' BPM · ' : ''}${sg.dur != null ? fmtShort(sg.dur) : ''}${sg.nEv ? ' · ' + sg.nEv + ' events' : ''}${sg.fingerprint ? '' : (sg.dur != null ? ' · no fingerprint' : '')}`;

  return (
    <div className={`song${active ? ' active' : ''}${over ? ' over' : ''}${missing ? ' missing' : ''}${fileOver ? ' filedrop' : ''}`} draggable data-song-id={sg.id}
      onDragStart={(e) => { e.dataTransfer.setData('song/idx', String(i)); e.dataTransfer.effectAllowed = 'move'; }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes('song/idx')) { e.preventDefault(); setSongDragOver(i); }
        else if (e.dataTransfer.types.includes('Files') && !fileOver) setFileOver(true);
      }}
      onDragLeave={(e) => {
        if (useApp.getState().songDragOver === i) setSongDragOver(null);
        if (fileOver && !e.currentTarget.contains(e.relatedTarget as Node)) setFileOver(false);
      }}
      onDrop={(e) => {
        setFileOver(false);
        // only a set-list row being dragged reorders: a file from the desktop carries no song/idx, and Number('') is 0 —
        // it used to move the first song onto this row (SET LIST below takes the files)
        if (!e.dataTransfer.types.includes('song/idx')) return;
        const from = Number(e.dataTransfer.getData('song/idx')); if (Number.isNaN(from)) return; e.preventDefault(); reorderSong(from, i);
      }}>
      <div className="row" data-help={standby ? `${sg.name}: ${standbySongHelp(liveHost)}` : missing ? `The audio file of ${sg.name} was not found. Click to ${menuOpen ? 'close' : 'open'} its actions — Relink audio… points it at the file again.` : undefined}
        aria-disabled={standby ? true : undefined} data-help-disabled={standby ? standbySongHelp(liveHost) : undefined}
        onClick={() => (missing ? setSongMenu(menuOpen ? -1 : i) : loadSong(i))}>
        <div className="sgrip">⋮⋮</div>
        <div className="num">{String(i + 1).padStart(2, '0')}</div>
        <div className="info">
          <div className="nm" title={sg.name}>{sg.name}</div>
          <div className="sub2">
            <div className="sub">{sub}</div>
            <div className="chan" title="music channel — pick L or R when the file carries timecode on the other side" onClick={(e) => e.stopPropagation()}>
              {SONG_CHANNELS.map((c) => (
                <div key={c.id} className={`cbit${songChannel(sg) === c.id ? ' on' : ''}`} title={c.title} onClick={(e) => { e.stopPropagation(); void setSongChannel(i, c.id); }}>{c.label}</div>
              ))}
            </div>
          </div>
        </div>
        {(missing || sg.jobs.analyze === 'RUNNING…' || active) && (
          <div className={`st${missing ? ' warn' : ''}`}>{missing ? '⚠ NO AUDIO' : sg.jobs.analyze === 'RUNNING…' ? 'ANALYZING…' : 'LOADED'}</div>
        )}
        <div className={`more${menuOpen ? ' on' : ''}`} onClick={(e) => { e.stopPropagation(); setSongMenu(menuOpen ? -1 : i); }}>⋯</div>
      </div>
      {menuOpen && (
        <div className="smenu">
          {actions.map((a) => (
            <div key={a.name} className="act" data-help-title={a.name} data-help={a.help} onClick={(e) => { e.stopPropagation(); a.run(); }}>
              <div className="ico" style={{ color: a.iconFg }}>{a.icon}</div>
              <div className="nm2">{a.name}</div>
              <div className="stt" style={{ color: a.stFg ?? JOB_FG[a.status] ?? '#575d6d' }}>{a.status}</div>
            </div>
          ))}
          {tcEdit && (
            <div className="tcrow">
              <div className="lbl">TC OFFSET</div>
              <input value={tcDraft ?? sg.tcOffset} placeholder="00:00:00:00" spellCheck={false}
                onChange={(e) => setTcDraft(e.target.value)}
                onBlur={(e) => commitTc(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); e.stopPropagation(); }}
                onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} />
              <div className="hint">HH:MM:SS:FF · Enter or click away to apply</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Decode a picked audio file, fingerprint it and add it to the set (drawer, browser). */
export async function importAudioFile(f: File): Promise<void> {
  const name = f.name.replace(/\.[^.]+$/, '');
  log('info', 'set list', `decoding "${f.name}" (${(f.size / 1048576).toFixed(1)} MB)`);
  try {
    const bytes = await f.arrayBuffer();
    const [buffer, fp] = await Promise.all([decodeSong(bytes.slice(0)), fingerprintBytes(bytes)]);
    await addAndAnalyze(name, buffer, f.name, { ...fp, durationSec: buffer.duration });
  } catch (err) {
    const e = err as Error;
    log('error', 'set list', `could not decode "${f.name}" · ${e.message || e}`, e.stack);
  }
}

/** Native "+ Add songs": multi-file picker → the background import queue. */
async function addSongsNative() {
  try {
    const r = await invoke<string[]>('pickFiles', ['Add songs to the set', AUDIO_FILTER, usePrefs.getState().home]);
    const paths = Array.isArray(r) ? r.filter((p) => typeof p === 'string' && p) : [];
    if (!paths.length) return;
    void queueImports(paths.map((p) => ({ name: stem(p), path: p })));
  } catch (e) { log('error', 'set list', `add song · ${(e as Error).message}`); }
}

/** ORDER FROM CSV: a running order (one song per line, or a name / title column) rearranges the set list by name. */
async function orderFromCsvNative() {
  try {
    const r = await invoke<string>('pickFile', ['Set list order (CSV or text, one song per line)', '*.csv;*.txt;*.tsv', usePrefs.getState().home]);
    const path = typeof r === 'string' ? r.trim() : '';
    if (!path) return;
    applySetlistOrder(await fs().readText(path), path.replace(/^.*[\\/]/, ''));
  } catch (e) { log('error', 'set list', `order from csv · ${(e as Error).message}`); }
}

const ORDER_FILE = /\.(csv|txt|tsv)$/i;

/** REAPER files dropped on SET LIST [0.40.0]: the first goes into the song whose row it landed on, never into another song. */
function dropReaperFiles(files: File[], rowId: string | null): void {
  const songs = useApp.getState().songs;
  const first = files[0];
  if (!songs.length) { log('warn', 'reaper', 'add the song first — a REAPER file goes into a song of the set'); return; }
  if (!rowId || !songs.some((s) => s.id === rowId)) { log('warn', 'reaper', `drop the REAPER file on the song's row — ${first.name} went into no song`); return; }
  if (files.length > 1) log('warn', 'reaper', `one REAPER file at a time — imported ${first.name}, left ${files.length - 1} other${files.length === 2 ? '' : 's'}`);
  void importReaperFile(rowId, first, { by: 'ui' }).catch(() => undefined);
}

/**
 * A Live Set dropped on SET LIST [0.53.0]: on a song's row it opens IMPORT FROM ABLETON LIVE for that song; anywhere
 * else (an empty set list too) on the whole set [0.54.0].
 */
function dropLiveSets(files: File[], rowId: string | null): void {
  const songs = useApp.getState().songs;
  const first = files[0];
  if (files.length > 1) log('warn', 'ableton', `one Live Set at a time — opened ${first.name}, left ${files.length - 1} other${files.length === 2 ? '' : 's'}`);
  if (!rowId || !songs.some((s) => s.id === rowId)) { void openAbletonSetFile(first); return; }
  void openAbletonFile(rowId, first);
}

/** Native "+ ADD FOLDER": every audio file in a folder (a client delivery), in name order. */
async function addFolderNative() {
  try {
    const dir = await pickPath('folder', 'Add a folder of songs to the set', usePrefs.getState().home);
    if (!dir) return;
    const entries = await fs().list(dir);
    const files = entries.filter((e) => !e.isDir && isAudioName(e.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    if (!files.length) { log('warn', 'set list', `no audio files in ${dir}`); return; }
    log('info', 'set list', `${files.length} audio file${files.length === 1 ? '' : 's'} in ${dir}`);
    void queueImports(files.map((e) => ({ name: stem(e.name), path: e.path })));
  } catch (e) { log('error', 'set list', `add folder · ${(e as Error).message}`); }
}

function LibraryList({ onClose }: { onClose: () => void }) {
  const entries = useLibrary((s) => s.entries);
  useLibrary((s) => s.rev);
  const songs = useApp((s) => s.songs);
  useEffect(() => { void libraryIndex(true); }, []);
  const inSet = new Set(songs.map((s) => s.id));
  const avail = entries.filter((e) => !inSet.has(e.record.id));
  const pick = (e: LibraryEntry) => { onClose(); void addFromLibrary(e); };
  return (
    <div className="libpick">
      <div className="libhd">
        <div className="t">SONG LIBRARY</div>
        <div className="n">{avail.length} not in this set</div>
        <div style={{ flex: 1 }} />
        <div className="x" data-help-title="Close library" data-help="Hide the SONG LIBRARY list. Nothing is added to the set." onClick={onClose}>✕</div>
      </div>
      {!entries.length && <div className="libempty">No songs in the library yet. Every song you add is stored under the StruKture home (Songs\…) with its notes, keyframes, cues, sections and analysis.</div>}
      {!!entries.length && !avail.length && <div className="libempty">Every library song is already in this set.</div>}
      {avail.map((e) => {
        const r = e.record;
        const meta = [r.fingerprint?.durationSec != null ? fmtShort(r.fingerprint.durationSec) : null, r.bpm ? `${r.bpm} BPM` : null, `${r.notes?.length ?? 0} notes`, r.cues?.length ? `${r.cues.length} cues` : null, r.stems ? 'stems' : null, r.analysisCache ? 'cached' : null].filter(Boolean).join(' · ');
        return (
          <div key={r.id} className="librow" onClick={() => pick(e)} title={r.audio?.path}
            data-help-title={r.title}
            data-help={`Add ${r.title} to the set with its notes, keyframes, cues and analysis from the library. If its audio file is not where it was, it is listed as NO AUDIO, ready to relink.`}>
            <div className="nm">{r.title}</div>
            <div className="sub">{meta}</div>
          </div>
        );
      })}
    </div>
  );
}

export function Drawer() {
  const open = useApp((s) => s.drawer);
  const songs = useApp((s) => s.songs);
  const toggleDrawer = useApp((s) => s.toggleDrawer);
  const [lib, setLib] = useState(false);
  const [dropping, setDropping] = useState(false);
  const imp = useImport();
  const standby = useStandby();
  useEffect(() => { if (!open) setLib(false); }, [open]);
  if (!open) return null;

  const onOrderFile = (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = '';
    if (f) void f.text().then((t) => applySetlistOrder(t, f.name));
  };
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? [...e.target.files] : [];
    e.target.value = '';
    void queueImports(files.map((f) => ({ name: stem(f.name), file: f })));
  };
  // drag-and-drop of audio files from the desktop / a client's folder (panel and row drags carry their own types)
  const hasFiles = (e: React.DragEvent) => [...e.dataTransfer.types].includes('Files');
  // (a STANDBY takes no files: its guard stops the drop, so nothing says "drop to add")
  const onDragOver = (e: React.DragEvent) => { if (hasFiles(e) && !standby) { e.preventDefault(); if (!dropping) setDropping(true); } };
  const onDrop = (e: React.DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDropping(false);
    const all = [...e.dataTransfer.files];
    // the row the drop landed on, read now (the event is gone once the texts are read): a REAPER file goes into that song only
    // (a FILLER row [0.58.0] is no song to import into: a file dropped there goes where a drop between rows goes)
    const rowId = (e.target as HTMLElement).closest?.<HTMLElement>('.song:not(.filler)')?.dataset.songId ?? null;
    const files = all.filter((f) => isAudioName(f.name));
    if (files.length) void queueImports(files.map((f) => ({ name: stem(f.name), file: f })));
    void (async () => {
      const texts = await Promise.all(all.filter((f) => ORDER_FILE.test(f.name)).map(async (f) => ({ f, text: await f.text().catch(() => '') })));
      const reaperCsvs = new Set(texts.filter((x) => isReaperCsv(x.text)).map((x) => x.f));
      // only a text that is not REAPER's marker list is a running order
      const order = texts.find((x) => !reaperCsvs.has(x.f));
      if (order) applySetlistOrder(order.text, order.f.name);
      const markers = all.filter((f) => /\.(rpp|mid|midi)$/i.test(f.name) || reaperCsvs.has(f));
      const sets = all.filter((f) => /\.als$/i.test(f.name));
      if (sets.length) dropLiveSets(sets, rowId);
      if (markers.length) dropReaperFiles(markers, rowId);
      else if (!files.length && !order && !sets.length) log('warn', 'set list', 'no audio files in the drop (wav · mp3 · flac · aif · aiff · ogg · m4a) — a .csv / .txt reorders the set list; a REAPER .rpp, marker .csv or .mid, or an Ableton Live Set (.als), goes into the song it is dropped on');
    })();
  };
  const cur = Math.min(imp.total, imp.done + 1);

  return (
    <>
      <div className="drawer-scrim" onClick={toggleDrawer} />
      <div className={`drawer${dropping ? ' dropping' : ''}`} onDragOver={onDragOver} onDragLeave={() => setDropping(false)} onDrop={onDrop}>
        {/* BACKUP [0.43.0]: read-only on a STANDBY, as a panel body is — closing it still works */}
        <StandbyGuard panelKey="settracker">
        <div className="hd">
          <div className="t">SET LIST</div>
          <div className="n">{songs.filter((s) => !s.filler).length} SONGS{songs.some((s) => s.filler) ? ` · ${songs.filter((s) => s.filler).length} FILLER${songs.filter((s) => s.filler).length === 1 ? '' : 'S'}` : ''}</div>
          <div style={{ flex: 1 }} />
          <div className="x" data-standby-ok="" onClick={toggleDrawer}>✕</div>
        </div>
        {imp.running && (
          <div className="imp">
            <div className="imp-row">
              <div className="imp-t">IMPORTING {cur} / {imp.total}</div>
              <div className="imp-n" title={imp.current}>{imp.current}</div>
              <div className="x" title="stop after the current song" data-help-title="Stop importing" data-help="Stop the import — the songs still waiting are not read. Songs already added stay in the set." onClick={cancelImports}>✕</div>
            </div>
            <div className="imp-bar"><div style={{ width: `${Math.round((imp.done / Math.max(1, imp.total)) * 100)}%` }} /></div>
          </div>
        )}
        {!imp.running && imp.failed.length > 0 && <div className="imp done">{imp.failed.length} import{imp.failed.length === 1 ? '' : 's'} failed — see the LOG panel</div>}
        {dropping && <div className="imp drop">drop to add {'\u2014'} every audio file lands in the set list; a REAPER .rpp, marker CSV or .mid, or a Live Set (.als), goes into the song it is dropped on</div>}
        <div className="list">
          {songs.map((sg, i) => (sg.filler ? <FillerRow key={sg.id} sg={sg} i={i} /> : <SongRow key={sg.id} sg={sg} i={i} />))}
          {isNative() ? (
            <>
              <div className="addsong" data-help="Pick one or more audio files (wav, mp3, flac, aif, ogg, m4a). They are added and analysed one after another in the background; audio already in the set is skipped, and a song the library knows comes back with its work." onClick={() => { void addSongsNative(); }}>+ Add songs to set</div>
              <div className="addsong" title="every audio file in a folder, in name order — a client delivery in one go" onClick={() => { void addFolderNative(); }}>+ ADD FOLDER</div>
              {songs.length > 1 && <div className="addsong" title="a running order as CSV or text (one song per line, or a name / title column) rearranges the set list by song name; songs the file does not name stay at the end" onClick={() => { void orderFromCsvNative(); }}>⇅ ORDER FROM CSV</div>}
            </>
          ) : (
            <>
              <label className="addsong" data-help="Pick one or more audio files. They are added and analysed one after another in the background; audio already in the set is skipped, and a song the library knows comes back with its work.">
                + Add songs to set
                <input type="file" accept="audio/*" multiple onChange={onFile} style={{ display: 'none' }} />
              </label>
              {songs.length > 1 && (
                <label className="addsong" title="a running order as CSV or text (one song per line) rearranges the set list by song name">
                  ⇅ ORDER FROM CSV
                  <input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" onChange={onOrderFile} style={{ display: 'none' }} />
                </label>
              )}
            </>
          )}
          <div className="addsong" data-help-title="From Ableton Live" data-help="Pick an Ableton Live Set (.als) and bring the whole set in: its locators are its songs. Each song not in this set list is rendered from the set's own audio (the Samples folder next to the .als) and added, then every song takes the set's tempo, sections, cues, TC offset, MIDI notes and automation. Nothing has to be bounced in Live. A dialog shows the songs first." onClick={() => { void pickAbletonSet(); }}>⇣ FROM ABLETON LIVE…</div>
          {/* FILLER slots [0.58.0] */}
          <div className="addsong" data-help-title="+ Filler" data-help="Add a FILLER at the end of the set list: an entry that is not a song — a look to punt with when a track has no programmed visuals. A new one is 4 bars at 120 BPM with three empty lanes, and the first filler is the DEFAULT (★), the one DECK SYNC falls back to on a track not in the set list. Start it (a click on its row) and give it its own routes in ROUTING and a few bars of loops in KEYFRAMES; they run on the live beat — the followed deck, Ableton Link, ESSENTIA, the capture's tempo, else its own BPM. Its ⋯ holds its name, loop, BPM, DEFAULT, MOODS and the TRANSPORT cue each app gets. No undo: ✕ REMOVE in its ⋯ takes it out." onClick={() => { addFiller(); }}>+ FILLER</div>
          <div className={`addsong lib${lib ? ' on' : ''}`} data-help={lib ? 'Hide the SONG LIBRARY list.' : 'List the songs in the song library that are not in this set. Clicking one adds it with its notes, keyframes, cues and analysis.'} onClick={() => setLib(!lib)}>+ FROM LIBRARY</div>
          {lib && <LibraryList onClose={() => setLib(false)} />}
        </div>
        <div className="ft">Drop audio files here (or a whole client folder via + ADD FOLDER): songs are added and analysed one after another in the background. Drop or pick a .csv running order to rearrange the set by name. Drop a REAPER project (.rpp), marker / region CSV or .mid on a song to bring its markers and regions in, or the Ableton Live Set (.als) it was bounced from to bring in its tempo, sections, cues, TC offset, notes and automation. ⇣ FROM ABLETON LIVE… brings a whole Live Set in, its songs rendered from the set's own audio — no bouncing in Live. Selecting a song loads its analysis into every panel. + FILLER adds a filler, a look to punt with when a track has no visuals: a click on its row starts it, its ⋯ sets it up. Order = performance order. Songs keep their notes, keyframes and cues in the song library; a filler lives in the show file.</div>
        </StandbyGuard>
      </div>
    </>
  );
}
