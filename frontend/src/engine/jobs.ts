/**
 * Set-list jobs: Create stems (real Demucs separation through the managed
 * stem engine when the host has it, otherwise the analysis-derived stems the
 * STEMS panel shows), Extract MIDI (Standard MIDI File from the analysis) and
 * the per-song asset folder (Reveal folder).
 */
import { allSongData, songDataFor } from './state';
import { buildMidiFile } from './midiFile';
import { useMidi } from './midi';
import { attachRealStems, attachStemParts, setStemJob, stemDefs, stemsLoading } from './stems';
import { songChannel } from './channel';
import { stemJobOptions, stemsDeviceText, useStemEngine } from './stemEngine';
import { decodePath } from './songs';
import { jobSong, keepInLibrary, rowOfJob, songDirFor, songEntry, writeSongRecord } from './libraryStore';
import { stemsMeta } from './library';
import { markProjectDirty } from './projectStore';
import { fs, join, safeFileName } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';
import { invoke, isNative } from '@/bridge/juce';
import { useApp } from '@/store/app';
import { log } from '@/log/log';

const isAbs = (p: string) => /^([a-zA-Z]:[\\/]|\/|\\\\)/.test(p);

function songIndex(id: string): number {
  return useApp.getState().songs.findIndex((s) => s.id === id);
}

interface StemFile { stem: string; path: string; audioUrl?: string }
interface StemStatus {
  state?: string; progress01?: number; message?: string; stemsDir?: string; trackDir?: string; error?: string;
  /** device: where Demucs ran ('cuda' | 'mps' | 'cpu' | 'auto'); gpuFailure: why a GPU run was redone on the CPU [0.52.2] */
  result?: { stems?: StemFile[]; backend?: string; model?: string; stemsDir?: string; device?: string; gpuFailure?: string };
}

/** Load a separated stem's bytes: through the resource provider while the job is alive, else from the file as a song's are. */
async function loadStemBytes(file: { path: string; url?: string }): Promise<ArrayBuffer | null> {
  if (file.url) {
    try { const r = await fetch(file.url); if (r.ok) return await r.arrayBuffer(); } catch { /* fall through */ }
  }
  const buf = await decodePath(file.path, file.path);
  if (!buf) return null;
  // already decoded; hand the caller the raw channel through a minimal WAV so decodeAudio works uniformly
  return encodeWav(buf);
}

/** 16-bit PCM WAV from an AudioBuffer (mono/stereo) — used to funnel a decoded native buffer through the common decode path. */
export function encodeWav(buf: AudioBuffer): ArrayBuffer {
  const ch = Math.min(2, buf.numberOfChannels);
  const n = buf.length;
  const out = new ArrayBuffer(44 + n * ch * 2);
  const v = new DataView(out);
  const w = (o: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, ch, true);
  v.setUint32(24, buf.sampleRate, true); v.setUint32(28, buf.sampleRate * ch * 2, true); v.setUint16(32, ch * 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * ch * 2, true);
  let o = 44;
  const chans = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, chans[c][i])); v.setInt16(o, Math.round(s < 0 ? s * 0x8000 : s * 0x7fff), true); o += 2; }
  return out;
}

/**
 * Create stems for song `i`. A separation takes minutes: what it made goes to the song wherever it is by then — moved in
 * the set list, under another id, in another show that holds it — else into its library record [0.64.0].
 */
export async function createStems(i: number): Promise<void> {
  const app = useApp.getState();
  const song = app.songs[i];
  if (!song) return;
  const data = songDataFor(song.id);
  if (!data.analysis) { log('warn', 'stems', `"${song.name}" · analyze first (load the song)`); return; }
  const mine = jobSong(song);
  /** the row's chip once the job is over: of the song that has the result, or (it got other audio) of the one it was started for */
  const chip = (state: 'DONE' | '—') => {
    const j = rowOfJob(mine);
    if (j >= 0) { useApp.getState().setJob(j, 'stems', state); return; }
    const k = useApp.getState().songs.findIndex((s) => allSongData().get(s.id) === data);
    if (k >= 0) useApp.getState().setJob(k, 'stems', '—');
  };
  app.setJob(i, 'stems', 'RUNNING…');
  const { stemsOn, stemsModel } = usePrefs.getState();
  const engineOpts = stemJobOptions(useStemEngine.getState(), stemsOn, stemsModel);
  const engine = engineOpts?.backend === 'deformer' ? 'DeFormer' : 'Demucs';
  if (engineOpts && stemsModel !== 'demucs' && engine === 'Demucs') log('warn', 'stems', `"${song.name}" · ${useStemEngine.getState().deformerState === 'ready' ? 'DeFormer needs the NVIDIA GPU (Settings › MODELS › Stems run on)' : 'DeFormer is not ready (Settings › MODELS › INSTALL DEFORMER)'}, so Demucs makes these stems`);
  if (isNative() && isAbs(song.source) && engineOpts) {
    try {
      // stems land in the song's library folder (Songs\<slug>\Stems\<job>) when the song has an identity
      const opts: Record<string, unknown> = { ...engineOpts };
      const channel = songChannel(song);
      if (channel !== 'stereo') opts.channel = channel; // the host extracts that side before Demucs (timecode on the other one)
      if (song.fingerprint && fs().kind === 'native') {
        try { const dir = await songDirFor(song.id, song.name); opts.trackDir = dir; opts.outputDir = join(dir, 'Stems'); }
        catch (e) { log('warn', 'stems', `song folder · ${(e as Error).message} — using the project assets folder`); }
      }
      const job = await invoke<{ jobId?: string; error?: string }>('startStemSeparation', [song.id, song.source, opts]);
      if (!job?.jobId) throw new Error(job?.error || 'could not start the native stem job');
      const where = opts.device === 'cpu' ? 'CPU' : opts.device ? stemsDeviceText() : '';
      log('info', 'stems', `"${song.name}" · ${engine} separation started${channel !== 'stereo' ? ` on the ${channel} channel` : ''}${where ? ` on the ${where}` : ''} · job ${job.jobId}`);
      let lastStep = '';
      for (let n = 0; n < 43_800; n++) {   // six hours and a bit: the host ends a job at six
        await new Promise((r) => setTimeout(r, 500));
        const st = await invoke<StemStatus>('getStemSeparationStatus', [job.jobId]);
        const pct = Math.round((st.progress01 || 0) * 100);
        const msg = `${st.state || '?'} · ${pct}% · ${st.message || ''}`;
        // a message that counts percent is a LOG line every 5 %: the button has each one
        const step = st.message?.includes('%') ? `${st.state} ${Math.floor(pct / 5)}` : msg;
        if (step !== lastStep) { lastStep = step; log('info', 'stems', `"${song.name}" · ${msg}`); useApp.getState().setJob(rowOfJob(mine), 'stems', 'RUNNING…'); }
        // the STEMS panel's CREATE STEMS button reads the same progress [0.59.0]
        setStemJob({ songId: song.id, pct, message: st.message || st.state || '' });
        if (st.state === 'complete') {
          const files: Record<string, { path: string; url?: string }> = {};
          for (const f of st.result?.stems || []) if (f.stem && f.path) files[f.stem] = { path: f.path, url: f.audioUrl };
          const stemsDir = st.stemsDir || st.result?.stemsDir || '';
          const meta = { jobId: job.jobId, dir: stemsDir, trackDir: st.trackDir, backend: st.result?.backend || 'Demucs', model: st.result?.model || 'htdemucs', channel: channel !== 'stereo' ? channel : undefined, files };
          if (st.result?.gpuFailure) log('warn', 'stems', `"${song.name}" · ${engine} failed on the GPU, so the stems were separated on the CPU · ${st.result.gpuFailure}`);
          log('info', 'stems', `"${song.name}" · ${Object.keys(files).length} stems written → ${stemsDir}${rowOfJob(mine) >= 0 ? ' · loading audio…' : ''}`);
          const at = useApp.getState().songs[rowOfJob(mine)];
          if (at) {
            songDataFor(at.id).stemsDir = stemsDir;
            // (in the show, and marked so, before their audio is decoded: a show closed meanwhile has them)
            const loading = attachRealStems(at.id, meta, (_stem, file) => loadStemBytes(file));
            markProjectDirty('song');
            if (at.fingerprint) void writeSongRecord(at.id);
            const loaded = await loading;
            log('info', 'stems', `"${song.name}" · ${loaded} separated stems ready · S in the STEMS panel plays the real audio`);
          } else await keepInLibrary(mine, `the ${Object.keys(files).length} separated stems`, { stems: stemsMeta({ ...meta, buffers: {}, curves: {} }) });
          chip('DONE');
          setStemJob(null);
          return;
        }
        if (st.state === 'error' || st.state === 'cancelled' || st.state === 'missing') throw new Error(st.message || st.error || st.state);
      }
      throw new Error('stem job timed out');
    } catch (e) {
      chip('—');
      setStemJob(null);
      log('error', 'stems', `"${song.name}" · ${(e as Error).message}`);
      return;
    }
  }
  // browser / no engine / unsaved file: the STEMS panel's analysis-derived stems (no separation model — fail-closed)
  const defs = stemDefs(data.analysis);
  await new Promise((r) => setTimeout(r, 200));
  chip('DONE');
  const why = !isNative() ? 'stem separation runs in the desktop app'
    : !engineOpts ? `stem engine ${useStemEngine.getState().state} · Settings › MODELS › INSTALL STEM ENGINE`
      : 'the song needs a file path (add it from disk) for native separation';
  log('warn', 'stems', `"${song.name}" · ${defs.length} stems derived from the analysis · ${why}`);
}

/** Re-attach restored real stems (project load) when the song becomes active; `parts`: DeFormer's parts of OTHER too. */
export async function ensureStemAudio(songId: string, parts = false): Promise<void> {
  const rs = songDataFor(songId).stems;
  if (!rs || !isNative()) return;
  const load = (_stem: string, file: { path: string }) => loadStemBytes({ path: file.path });
  await stemsLoading(rs);   // (a separation just made, or another call, is reading them already)
  if (!Object.keys(rs.buffers).length && songDataFor(songId).stems === rs) {
    const n = await attachRealStems(songId, rs, load);
    if (n) log('info', 'stems', `${n} separated stems re-attached from ${rs.dir}`);
  }
  if (parts) await attachStemParts(songId, load);
}

/** Reveal the song's asset folder (native): the stem job's track folder, else the per-song folder under the assets home. */
export async function revealSongFolder(i: number): Promise<void> {
  const song = useApp.getState().songs[i];
  if (!song) return;
  if (!isNative()) { log('warn', 'set list', 'folders open in the desktop app'); return; }
  const d = songDataFor(song.id);
  // the song library folder first (Songs\<slug>), then wherever a stem job wrote
  let path = songEntry(song.id)?.dir || d.stems?.trackDir || (d.stems?.dir ? d.stems.dir.replace(/[\\/]stems[\\/][^\\/]+[\\/]?$/i, '') : '');
  if (!path && song.fingerprint) { try { path = await songDirFor(song.id, song.name); } catch { /* fall through */ } }
  if (!path) {
    try {
      const r = await invoke<Record<string, unknown>>('ensureSongAssetFolder', [song.name]);
      path = String(r?.songDir || r?.path || r?.songsRoot || '');
    } catch (e) { log('warn', 'set list', `song folder · ${(e as Error).message}`); }
  }
  if (!path) { log('warn', 'set list', `no asset folder yet for "${song.name}"`); return; }
  try {
    const r = await invoke<{ ok?: boolean; error?: string }>('revealPath', [path]);
    if (r?.ok) log('info', 'set list', `revealed ${path}`); else log('warn', 'set list', `reveal · ${r?.error || 'failed'}`);
  } catch (e) { log('warn', 'set list', `reveal · ${(e as Error).message}`); }
}

function bytesToBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function extractMidi(i: number): Promise<void> {
  const app = useApp.getState();
  const song = app.songs[i];
  if (!song) return;
  const data = songDataFor(song.id);
  const A = data.analysis;
  if (!A) { log('warn', 'midi', `"${song.name}" · analyze first (load the song)`); return; }
  app.setJob(i, 'midi', 'RUNNING…');
  const bytes = buildMidiFile(A, useMidi.getState().chans, song.name);
  const name = `${safeFileName(song.name, 'song')}.mid`;
  const nEv = A.events.KICK.length + A.events.SNARE.length + A.events.HAT.length + A.bassNotes.length;
  try {
    // the song's library folder gets a Midi\ folder with the file (no dialog); songs without a fingerprint fall back to a save dialog
    let saved = '';
    if (song.fingerprint) {
      try {
        const dir = await songDirFor(song.id, song.name);
        const midiDir = join(dir, 'Midi');
        await fs().mkdir(midiDir);
        saved = join(midiDir, name);
        await fs().writeBinary(saved, bytes);
        log('info', 'midi', `"${song.name}" · ${nEv} notes → ${saved}`);
      } catch (e) {
        saved = '';
        log('warn', 'midi', `"${song.name}" · could not write into the song folder · ${(e as Error).message}`);
      }
    }
    if (saved && isNative()) {
      // written; nothing else to do
    } else if (isNative()) {
      const r = await invoke<{ ok?: boolean; error?: string; canceled?: boolean; path?: string }>('saveBinaryFile', [name, bytesToBase64(bytes), '*.mid']);
      if (r?.ok) log('info', 'midi', `"${song.name}" · ${nEv} notes → ${r.path || name}`);
      else if (r?.canceled) log('info', 'midi', `"${song.name}" · MIDI export cancelled`);
      else throw new Error(r?.error || 'save failed');
    } else {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([bytes.slice().buffer as ArrayBuffer], { type: 'audio/midi' }));
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      log('info', 'midi', `"${song.name}" · ${nEv} notes → ${name}`);
    }
    const j = songIndex(song.id);
    if (j >= 0) useApp.getState().setJob(j, 'midi', 'DONE');
  } catch (e) {
    const j = songIndex(song.id);
    if (j >= 0) useApp.getState().setJob(j, 'midi', '—');
    log('error', 'midi', `"${song.name}" · ${(e as Error).message}`);
  }
}
