/**
 * STAGE DESIGN's BAKE: the finished DMX of a song, made in EZY Stage Design and played here without it. Two files a song
 * in Documents\\StruKture\\Stage Design: `<name>.json` says what it is (format "strukture.dmx-bake.1": whose song, how
 * long, which universes, the size and SHA-256 of the other) and `<name>.bin` is the DMX, gzipped.
 *
 * Unpacked, the DMX is `EZYDMX1\n` and then frames, little-endian, their times rising from the song's 0 s:
 *   f64 seconds · u16 count · count × (u16 universe, 512 channel values)
 * A frame names only the universes that changed; every other keeps its values. Universes count from 1, as ROUTING's do.
 *
 * Pure: no stores, no files (engine/stageDesignStore.ts reads them).
 */

export const BAKE_FORMAT = 'strukture.dmx-bake.1';
export const DMX_CHANNELS = 512;
/** the most a bake may unpack to: more than an hour of four busy universes */
export const BAKE_MAX_BYTES = 256 * 1024 * 1024;
const HEAD = 'EZYDMX1\n';
const FRAME_BYTES = 10;
const ROW_BYTES = 2 + DMX_CHANNELS;

export interface BakeManifest {
  app: string;
  version: string;
  /** ISO 8601, UTC */
  made: string;
  song: { id: string; name: string; audioSha256: string | null };
  seconds: number;
  universes: number[];
  /** the .bin beside the manifest: a file name, never a path */
  dmx: string;
  sha256: string;
  unpacked: number;
  /** how many fixtures of each kind the bake keeps at 0 */
  held: { lasers: number; effects: number; motors: number };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown, most = 200): string => (typeof v === 'string' ? v.slice(0, most) : '');
const count = (v: unknown): number => (Number.isInteger(v) && (v as number) >= 0 ? (v as number) : 0);
const isSha = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);

/** A manifest as it was read from disk, checked — null when it is another file or not one this version can play. */
export function readBakeManifest(v: unknown): BakeManifest | null {
  if (!isObject(v) || v.format !== BAKE_FORMAT || !isObject(v.song)) return null;
  const { song, held } = v;
  const id = text(song.id), dmx = text(v.dmx, 260), seconds = Number(v.seconds), unpacked = count(v.unpacked);
  if (!id || !/^[^\\/:*?"<>|]+\.bin$/i.test(dmx) || !isSha(v.sha256) || !(seconds > 0 && seconds < 86400) || unpacked <= HEAD.length || unpacked > BAKE_MAX_BYTES) return null;
  const universes = Array.isArray(v.universes) ? v.universes.filter((u): u is number => Number.isInteger(u) && u >= 1 && u <= 32768) : [];
  if (!universes.length) return null;
  const h = isObject(held) ? held : {};
  return {
    app: text(v.app, 60), version: text(v.version, 30), made: text(v.made, 40), song: { id, name: text(song.name) || id, audioSha256: isSha(song.audioSha256) ? song.audioSha256 : null },
    seconds, universes: [...new Set(universes)].sort((a, b) => a - b), dmx, sha256: v.sha256, unpacked,
    held: { lasers: count(h.lasers), effects: count(h.effects), motors: count(h.motors) },
  };
}

/** The newest bake of a song: made for the same audio, or for the same song of the set list. */
export function bakeOfSong<T extends { manifest: BakeManifest }>(bakes: readonly T[], song: { id: string; fingerprint?: { sha256: string } } | null | undefined): T | null {
  if (!song) return null;
  const sha = song.fingerprint?.sha256;
  let best: T | null = null;
  for (const b of bakes) {
    const of = b.manifest.song;
    if ((sha && of.audioSha256 === sha) || of.id === song.id) { if (!best || b.manifest.made > best.manifest.made) best = b; }
  }
  return best;
}

export interface OpenBake {
  readonly universes: number[];
  readonly frames: number;
  /** What every universe says at a song second: the last values before it, up to the bake's end and after it. The map is the bake's own: read it at once. */
  at(seconds: number): ReadonlyMap<number, Uint8Array>;
}

/** Unpack a bake's bytes, to exactly `size`. */
export async function unpackBake(packed: Uint8Array, size: number): Promise<Uint8Array> {
  const stream = new ReadableStream<BufferSource>({ start(c) { c.enqueue(packed as Uint8Array<ArrayBuffer>); c.close(); } }).pipeThrough(new DecompressionStream('gzip'));
  const reader = stream.getReader();
  const out = new Uint8Array(size);
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > size) { void reader.cancel().catch(() => undefined); throw new Error('the bake is longer than it says'); }
    out.set(value, at);
    at += value.length;
  }
  if (at !== size) throw new Error('the bake is shorter than it says');
  return out;
}

/** Index an unpacked bake. Throws on one that is damaged: half a show is never played. */
export function openBake(bytes: Uint8Array): OpenBake {
  for (let i = 0; i < HEAD.length; i++) if (bytes[i] !== HEAD.charCodeAt(i)) throw new Error('this is not a DMX bake');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rows = new Map<number, { times: number[]; places: number[] }>();
  let at = HEAD.length, last = 0, frames = 0;
  while (at < bytes.length) {
    if (at + FRAME_BYTES > bytes.length) throw new Error('the bake ends in the middle of a frame');
    const seconds = view.getFloat64(at, true), n = view.getUint16(at + 8, true), end = at + FRAME_BYTES + n * ROW_BYTES;
    if (!(seconds >= last && seconds < Infinity) || end > bytes.length) throw new Error('the bake is damaged');
    for (at += FRAME_BYTES; at < end; at += ROW_BYTES) {
      const universe = view.getUint16(at, true);
      let row = rows.get(universe);
      if (!row) rows.set(universe, row = { times: [], places: [] });
      row.times.push(seconds);
      row.places.push(at + 2);
    }
    last = seconds;
    frames++;
  }
  if (!rows.size) throw new Error('the bake is empty');
  const now = new Map<number, Uint8Array>(), shown = new Map<number, number>();
  return {
    universes: [...rows.keys()].sort((a, b) => a - b), frames,
    at(seconds) {
      for (const [universe, { times, places }] of rows) {
        let lo = 0, hi = times.length;                          // the first change after `seconds`
        while (lo < hi) { const mid = (lo + hi) >> 1; if (times[mid] <= seconds) lo = mid + 1; else hi = mid; }
        if (!lo) { now.delete(universe); shown.delete(universe); continue; }
        if (shown.get(universe) === lo) continue;
        shown.set(universe, lo);
        now.set(universe, bytes.subarray(places[lo - 1], places[lo - 1] + DMX_CHANNELS));
      }
      return now;
    },
  };
}
