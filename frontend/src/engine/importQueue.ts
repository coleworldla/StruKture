/**
 * Bulk import — drop a client's folder of songs on the set list (or pick many
 * files / a folder) and they are added one after another in the background:
 * fingerprint, decode, library restore, analysis, library cache, then the
 * decoded audio is released again (lazy audio: only the active song stays in
 * memory). The first song into an empty set becomes the active one; the
 * workspace is not switched for the others. The queue belongs to the show it
 * was filled for: it stops when that show closes (dropImports) [0.64.0]. Then
 * the song library copies the originals (sourceCopy.ts) [0.66.1].
 */
import { create } from 'zustand';
import { useApp } from '@/store/app';
import { E, songDataFor } from './state';
import { analyzeBuffer, type Analysis } from './analysis';
import { songIdFor } from './songIdentity';
import { isNative } from '@/bridge/juce';
import { libraryIndex, restoreFromLibrary, writeAnalysisCache, writeSongRecord } from './libraryStore';
import { recordSummary, type Fingerprint } from './library';
import { keepSetCopies, keepSourceCopy } from './sourceCopy';
import { applySongChannel, setDecoded, songChannel } from './channel';
import { activateSong, autoDetectLtc, decodePath, decodeSong, fileIdHeldBack, fingerprintBytes, fingerprintPath, noteAddedUnread } from './songs';
import { markProjectDirty } from './projectStore';
import { log } from '@/log/log';
import { djLinkOf } from './deckMatch';

export interface ImportItem { name: string; path?: string; file?: File }

export interface ImportState {
  running: boolean;
  total: number;
  done: number;
  current: string;
  failed: { name: string; error: string }[];
  skipped: number;
  rev: number;
}

export const useImport = create<ImportState>(() => ({ running: false, total: 0, done: 0, current: '', failed: [], skipped: 0, rev: 0 }));

const bump = (patch: Partial<ImportState>) => useImport.setState((s) => ({ ...s, ...patch, rev: s.rev + 1 }));

export interface Loaded { buffer: AudioBuffer; fp: Fingerprint | null; source: string }

/** Injected for tests: how a queue item becomes audio, how audio becomes analysis, how a song is activated. */
export interface ImportDeps {
  load: (item: ImportItem) => Promise<Loaded | null>;
  analyze: (buffer: AudioBuffer) => Promise<Analysis>;
  activate: (i: number) => Promise<void>;
}

const AUDIO_EXT = /\.(wav|wave|mp3|flac|aif|aiff|aifc|ogg|oga|m4a|mp4|aac)$/i;
export function isAudioName(name: string): boolean { return AUDIO_EXT.test(name); }

export function defaultDeps(): ImportDeps {
  return {
    load: async (item) => {
      if (item.path) {
        const [fp, buffer] = await Promise.all([fingerprintPath(item.path), decodePath(item.path, item.name)]);
        return buffer ? { buffer, fp: fp ? { ...fp, durationSec: buffer.duration } : null, source: item.path } : null;
      }
      if (item.file) {
        const bytes = await item.file.arrayBuffer();
        const [buffer, fp] = await Promise.all([decodeSong(bytes.slice(0)), fingerprintBytes(bytes)]);
        return { buffer, fp: { ...fp, durationSec: buffer.duration }, source: isNative() ? '' : item.file.name };
      }
      return null;
    },
    // a step that yields to the UI between the analysis stages (no ANALYZING overlay in the background)
    analyze: (buffer) => analyzeBuffer(buffer, () => new Promise((r) => setTimeout(r, 0))),
    activate: (i) => activateSong(i),
  };
}

const queue: ImportItem[] = [];
let worker: Promise<void> | null = null;
let cancelled = false;
/** The run at work: a run of a show that closed is no longer it, and touches nothing when its wait ends. */
let current = 0;
/** the file at work is in the set list already */
let added = false;

/**
 * Add items to the import queue and start the worker when idle. Resolves when
 * the queue has drained (callers that fire-and-forget just ignore the promise).
 */
export function queueImports(items: ImportItem[], deps: ImportDeps = defaultDeps()): Promise<void> {
  const fresh = items.filter((it) => it && (it.path || it.file));
  if (!fresh.length) return worker || Promise.resolve();
  queue.push(...fresh);
  const st = useImport.getState();
  if (st.running) bump({ total: st.total + fresh.length });
  else bump({ running: true, total: fresh.length, done: 0, failed: [], skipped: 0, current: fresh[0].name });
  log('info', 'set list', `importing ${fresh.length} song${fresh.length === 1 ? '' : 's'}${st.running ? ' more' : ''} in the background`);
  if (!worker) {
    cancelled = false;
    const own: Promise<void> = run(deps, ++current).finally(() => { if (worker === own) worker = null; });
    worker = own;
  }
  return worker;
}

export function cancelImports(): void {
  if (!useImport.getState().running) return;
  cancelled = true;
  queue.length = 0;
  log('warn', 'set list', 'import cancelled — songs already added stay in the set');
}

/** The show closes (project.ts resetWorkspace): what its import had left to add is not added to the next one. */
export function dropImports(): void {
  const st = useImport.getState();
  if (!st.running) return;
  current++;
  worker = null;
  queue.length = 0;
  const left = st.total - st.done - (added ? 1 : 0);
  log('warn', 'set list', `import stopped — the show it was for was closed · ${left} file${left === 1 ? '' : 's'} not added`);
  bump({ running: false, current: '' });
}

export function importing(): boolean { return useImport.getState().running; }

async function run(deps: ImportDeps, own: number): Promise<void> {
  let pathlessWarned = false;
  const closed = () => own !== current;
  while (queue.length && !cancelled) {
    const item = queue.shift()!;
    added = false;
    bump({ current: item.name });
    try {
      const loaded = await deps.load(item);
      if (cancelled || closed()) break;
      if (!loaded) throw new Error('could not read the audio');
      const { buffer, fp, source } = loaded;
      if (fp) await libraryIndex().catch(() => undefined);
      if (closed()) break;
      // no wait from here to addSong: an add of the same file elsewhere meanwhile (the drawer, DECK HISTORY, MCP) is seen
      // the id names the bytes (songIdentity.ts): the file's id; the same audio twice is skipped
      if (fp && useApp.getState().songs.some((s) => s.fingerprint?.sha256 === fp.sha256)) {
        log('warn', 'set list', `"${item.name}" is already in the set (same audio) — skipped`);
        bump({ skipped: useImport.getState().skipped + 1 });
        continue;
      }
      // a song of other audio holding this file's id while the library has (or may have) the file's own record under it:
      // never a second folder for the file (songs.ts fileIdHeldBack) — failed, named in the LOG
      if (fp) {
        const held = fileIdHeldBack(fp.sha256);
        if (held) throw new Error(`not added — ${held}`);
      }
      const app = useApp.getState();
      const id = fp ? songIdFor(fp.sha256, app.songs.map((s) => s.id)) : undefined;
      const first = !app.songs.length;
      const i = useApp.getState().addSong({ name: item.name, dur: buffer.duration, bpm: null, nEv: null, source, id, fingerprint: fp ? { ...fp, durationSec: fp.durationSec ?? buffer.duration } : undefined }, { activate: false });
      added = true;
      const song = useApp.getState().songs[i];
      const d = songDataFor(song.id);
      // its row after each wait: the set list may have been reordered, the song removed (-1)
      const row = () => useApp.getState().songs.findIndex((s) => s.id === song.id);
      setDecoded(d, buffer);
      if (id) {
        const entry = await restoreFromLibrary(id).catch(() => null);
        if (closed()) break;
        if (entry) {
          const patch: Record<string, unknown> = {};
          if (entry.record.title && entry.record.title !== item.name) patch.name = entry.record.title;
          if (entry.record.tcOffset && entry.record.tcOffset !== '00:00:00:00') patch.tcOffset = entry.record.tcOffset;
          if (songChannel(entry.record) !== 'stereo') patch.channel = songChannel(entry.record);
          if (entry.record.dj) patch.dj = djLinkOf(entry.record.dj);
          if (Object.keys(patch).length) useApp.getState().updateSong(row(), patch);
          log('info', 'library', `"${entry.record.title || item.name}" restored from the song library · ${recordSummary(entry.record)}`);
        } else if (fp) noteAddedUnread(item.name, { id, sha: fp.sha256 });
      }
      const at = row();
      if (at < 0) continue;
      autoDetectLtc(at, d);
      applySongChannel(useApp.getState().songs[at], d);
      let analysed = false;
      if (!d.analysis) {
        useApp.getState().setJob(at, 'analyze', 'RUNNING…');
        const t0 = performance.now();
        const A = await deps.analyze(d.buffer!);
        if (closed()) break;
        d.analysis = A;
        analysed = true;
        log('info', 'analysis', `"${item.name}" · analysed in ${((performance.now() - t0) / 1000).toFixed(1)}s · ${Math.round(60 / d.analysis.beatDur)} BPM · ${d.analysis.sections.length} sections`);
      }
      const A = d.analysis;
      const j = row();
      if (j < 0) continue;
      useApp.getState().updateSong(j, { bpm: A.bpm, dur: A.dur, nEv: A.allEvents.length, missing: false });
      useApp.getState().setJob(j, 'analyze', 'DONE');
      if (fp) {
        if (analysed) await writeAnalysisCache(song.id).catch(() => false);
        await writeSongRecord(song.id).catch(() => null);
        // a dropped file has no path: it is kept in the song library now, and plays from there (the others: after the import)
        const kept = !!source || await keepSourceCopy(song.id, item.file);
        if (closed()) break;
        if (!kept && isNative() && !pathlessWarned) {
          pathlessWarned = true;
          log('warn', 'set list', 'dropped files carry no disk path inside the desktop app — without a copy in the song library they play now, but reopen as NO AUDIO until relinked; use + ADD FOLDER or + Add songs for a linked import');
        }
      }
      if (closed()) break;
      markProjectDirty('project');
      // (a song picked while the first one was analysed stays the active one)
      if (first && row() >= 0 && (!E.songId || E.songId === song.id)) {
        // the first song into an empty set becomes the active one; the set list stays open so the progress is visible
        const drawer = useApp.getState().drawer;
        await deps.activate(row());
        if (drawer) useApp.setState({ drawer: true });
      }
      else if (useApp.getState().songs[row()]?.source && useApp.getState().songs[useApp.getState().activeSong]?.id !== song.id) {
        // lazy audio: the file is on disk, so release the float audio until the song is activated
        d.buffer = null; d.stereo = undefined; d.channelApplied = undefined;
      }
    } catch (e) {
      if (closed()) break;
      const error = (e as Error).message || String(e);
      log('error', 'set list', `"${item.name}" · import failed · ${error}`);
      bump({ failed: [...useImport.getState().failed, { name: item.name, error }] });
    } finally {
      if (!closed()) bump({ done: useImport.getState().done + 1 });
    }
  }
  if (closed()) return;   // (dropImports said it, and the numbers are the next show's)
  const st = useImport.getState();
  const n = st.done - st.failed.length - st.skipped;
  log(st.failed.length ? 'warn' : 'info', 'set list', `import finished · ${n} added${st.skipped ? ` · ${st.skipped} already in the set` : ''}${st.failed.length ? ` · ${st.failed.length} failed` : ''}${cancelled ? ' · cancelled' : ''}`);
  bump({ running: false, current: '' });
  if (n > 0) void keepSetCopies();
}
