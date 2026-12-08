/**
 * Per-song spectrogram cache in the song's library folder (Songs/<slug>/spectro.bin).
 *
 * The ANALYSIS spectrogram (512 bins × 30 fps) takes seconds of main-thread
 * work to build after every song switch; cached, it is back in ~100 ms. Stored
 * as 8-bit dB (0.375 dB steps over the analysis window) — a 4-minute song is
 * ~3.7 MB. Native only: the file is written through the file store and read
 * back through the host's file route (a fetch, off the main thread). The song's
 * record names the file (its `spectroCache` stamp), written through the library's
 * record queue (libraryStore.ts patchSongRecord) once the file is down.
 */
import { invoke, isNative } from '@/bridge/juce';
import { fs, join } from '@/persist/fs';
import { log } from '@/log/log';
import { useApp } from '@/store/app';
import { songChannel } from './channel';
import { SPECTRO_CACHE_FILE } from './library';
import { patchSongRecord, songEntry, type LibraryEntry } from './libraryStore';
import { hooks as backupHooks } from './backupHooks';
import type { Spectro } from './state';

export { SPECTRO_CACHE_FILE };
/** dB window stored: magnitudes are relative to full scale (a 0 dBFS sine ≈ 1.0); 96 dB at 8 bits = 0.375 dB steps */
export const SPECTRO_DB_RANGE = 96;
const MAGIC = 0x50534b53; // 'SKSP'
const VERSION = 1;
const HEADER = 16;

/** Quantise linear magnitudes to 8-bit dB over [-dbRange, 0]. */
export function encodeSpectro(spec: Spectro, K: number, dbRange: number): Uint8Array {
  const out = new Uint8Array(HEADER + spec.data.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, MAGIC, true);
  dv.setUint16(4, VERSION, true);
  dv.setUint16(6, K, true);
  dv.setUint32(8, spec.n, true);
  dv.setFloat32(12, dbRange, true);
  const scale = 255 / dbRange;
  for (let i = 0; i < spec.data.length; i++) {
    const m = spec.data[i];
    const db = m > 0 ? Math.max(-dbRange, Math.min(0, 20 * Math.log10(m))) : -dbRange;
    out[HEADER + i] = Math.round((db + dbRange) * scale);
  }
  return out;
}

/** Back to linear magnitudes; null when the header does not match this song / build. */
export function decodeSpectro(bytes: Uint8Array, K: number, dbRange: number): Spectro | null {
  if (bytes.length < HEADER) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== MAGIC || dv.getUint16(4, true) !== VERSION || dv.getUint16(6, true) !== K) return null;
  const n = dv.getUint32(8, true);
  if (Math.abs(dv.getFloat32(12, true) - dbRange) > 1e-3 || bytes.length !== HEADER + n * K) return null;
  const data = new Float32Array(n * K);
  const step = dbRange / 255;
  const table = new Float32Array(256);
  for (let q = 0; q < 256; q++) table[q] = q === 0 ? 0 : Math.pow(10, (q * step - dbRange) / 20);
  for (let i = 0; i < data.length; i++) data[i] = table[bytes[HEADER + i]];
  return { data, n };
}

/**
 * The song's spectrogram as its record names it: the song's own record (songEntry — never a folder of other audio) and
 * the bytes and music channel it was built from. `stamp` is what the song is now.
 */
function cacheFor(songId: string): { entry: LibraryEntry; stamp: NonNullable<LibraryEntry['record']['spectroCache']> } | null {
  const song = useApp.getState().songs.find((s) => s.id === songId);
  const entry = songEntry(songId);
  const sha = song?.fingerprint?.sha256;
  if (!song || !entry || !sha) return null;
  return { entry, stamp: { file: SPECTRO_CACHE_FILE, sha256: sha, channel: songChannel(song) } };
}

/** The song is still of the bytes and on the music channel `stamp` names (the stamp is written only then). */
function stillOf(songId: string, stamp: { sha256: string; channel: string }): boolean {
  const song = useApp.getState().songs.find((s) => s.id === songId);
  return !!song && song.fingerprint?.sha256 === stamp.sha256 && songChannel(song) === stamp.channel;
}

/**
 * Write the built spectrogram into the song folder and name it in the song's record (fire and forget). The file goes
 * first — ~3.7 MB across the bridge, long enough for the song's 3 s record write, a relink's move or a retire to land —
 * so the stamp is written afterwards through the record queue (patchSongRecord), which looks the record up again in its
 * turn: never the record object found before the file went down (it wrote older work over newer, or a song.json back
 * into a folder a relink had retired). The song must still be of those bytes on that channel, and its record still in
 * that folder; else the file stays unnamed and is built again when next needed.
 */
export async function saveSpectroCache(songId: string, name: string, spec: Spectro, K: number, dbRange = SPECTRO_DB_RANGE): Promise<boolean> {
  if (!isNative()) return false;
  const c = cacheFor(songId);
  if (!c) return false;
  // BACKUP [0.43.0] (I10): a STANDBY never writes into a song folder it had before the copy — the spectrogram stays in
  // memory and is built again when next needed
  let w: 'write' | 'queue' | 'skip' = 'write';
  try { w = backupHooks.libraryWrite(songId, 'audioCache'); } catch { w = 'write'; }
  if (w !== 'write') return false;
  const path = join(c.entry.dir, c.stamp.file);
  try {
    const t0 = performance.now();
    await fs().writeBinary(path, encodeSpectro(spec, K, dbRange));
    if (!stillOf(songId, c.stamp) || !(await patchSongRecord(songId, c.stamp.sha256, c.entry.dir, { spectroCache: c.stamp }))) {
      log('info', 'library', `"${name}" · spectrogram written (${path}) but not named in the song's record — the song or its record changed while it was written; it is built again when next needed`);
      return false;
    }
    log('info', 'library', `"${name}" · spectrogram cached → ${path} (${((performance.now() - t0) / 1000).toFixed(1)} s)`);
    return true;
  } catch (e) {
    log('warn', 'library', `"${name}" · spectrogram cache not written · ${(e as Error).message}`);
    return false;
  }
}

/** A spectrogram read from the song folder; `legacy`: an earlier build's spectro.bin its record does not name yet (loadSpectroCache). */
export type CachedSpectro = Spectro & { legacy?: true };

/**
 * Read a cached spectrogram through the host's file route; null when there is none — or when the song's record does
 * not name one built from the song's bytes on its music channel (a spectro.bin with the right frame count is not enough).
 * A record with no `spectroCache` field at all is one of an earlier build, which wrote spectro.bin without naming it:
 * that file is read as before — taken as built from the record's bytes on the record's channel, so only while that is
 * the song's channel — and comes back `legacy`: bands.ts checks its frame count and, taking it, has it named
 * (adoptLegacySpectroCache), so every existing library keeps its spectrograms through the upgrade.
 */
export async function loadSpectroCache(songId: string, K: number, dbRange = SPECTRO_DB_RANGE): Promise<CachedSpectro | null> {
  if (!isNative()) return null;
  const c = cacheFor(songId);
  if (!c) return null;
  const named = c.entry.record.spectroCache;
  const legacy = !named && songChannel(c.entry.record) === c.stamp.channel;
  if (!legacy && (!named || named.sha256 !== c.stamp.sha256 || named.channel !== c.stamp.channel)) return null;
  const path = join(c.entry.dir, named?.file || SPECTRO_CACHE_FILE);
  try {
    const f = await invoke<{ ok?: boolean; url?: string }>('registerDataFile', [path]); // the audio route refuses .bin
    if (!f?.ok || !f.url) return null;
    const res = await fetch(f.url);
    if (!res.ok) return null;
    const spec = decodeSpectro(new Uint8Array(await res.arrayBuffer()), K, dbRange);
    return spec && legacy ? { ...spec, legacy: true } : spec;
  } catch {
    return null;
  }
}

/**
 * bands.ts took an earlier build's spectro.bin (loadSpectroCache `legacy`: its frame count is the song's): name it in the
 * song's record, so from now on it is read as any other — when the record names none and the song is of its bytes on
 * the record's channel, through the record queue (patchSongRecord: only while that record is still in that folder).
 */
export async function adoptLegacySpectroCache(songId: string): Promise<boolean> {
  if (!isNative()) return false;
  const c = cacheFor(songId);
  if (!c || c.entry.record.spectroCache || songChannel(c.entry.record) !== c.stamp.channel) return false;
  const name = c.entry.record.title || songId;
  try {
    if (!(await patchSongRecord(songId, c.stamp.sha256, c.entry.dir, { spectroCache: c.stamp }))) return false;
    log('info', 'library', `"${name}" · spectrogram of an earlier build taken and named in the song's record (${join(c.entry.dir, c.stamp.file)})`);
    return true;
  } catch (e) {
    log('warn', 'library', `"${name}" · spectrogram of an earlier build not named in the song's record · ${(e as Error).message}`);
    return false;
  }
}
