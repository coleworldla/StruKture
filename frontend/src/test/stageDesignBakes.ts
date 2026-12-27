/** Bakes as EZY Stage Design writes them (engine/stageDesignBake.ts), for tests. */
import { gzipSync } from 'node:zlib';
import { sha256Hex } from '@/persist/hash';
import { BAKE_FORMAT } from '@/engine/stageDesignBake';

export type BakeRow = [seconds: number, universes: Record<number, number[]>];

export function bakeBytes(rows: readonly BakeRow[]): Uint8Array {
  const parts: number[] = [...'EZYDMX1\n'].map((c) => c.charCodeAt(0));
  for (const [seconds, universes] of rows) {
    const head = new DataView(new ArrayBuffer(10)), own = Object.entries(universes);
    head.setFloat64(0, seconds, true);
    head.setUint16(8, own.length, true);
    parts.push(...new Uint8Array(head.buffer));
    for (const [u, values] of own) { parts.push(Number(u) & 255, Number(u) >> 8); for (let i = 0; i < 512; i++) parts.push(values[i] ?? 0); }
  }
  return new Uint8Array(parts);
}

export async function bakeFiles(song: { id: string; name?: string; audioSha256?: string | null }, rows: readonly BakeRow[], more: Record<string, unknown> = {}) {
  const raw = bakeBytes(rows), packed = new Uint8Array(gzipSync(raw));
  const manifest = {
    format: BAKE_FORMAT, app: 'EZY Stage Design', version: '1.0', made: '2026-12-27T12:00:00Z', song: { name: song.id, audioSha256: null, ...song },
    seconds: 20, frames: rows.length, universes: [...new Set(rows.flatMap(([, u]) => Object.keys(u).map(Number)))].sort((a, b) => a - b),
    dmx: `${song.id}.bin`, bytes: packed.length, unpacked: raw.length, sha256: await sha256Hex(packed), held: { lasers: 0, effects: 0, motors: 0 }, ...more,
  };
  return { raw, packed, manifest };
}
