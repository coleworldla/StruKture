import { describe, expect, it } from 'vitest';
import { bakeBytes, bakeFiles } from '@/test/stageDesignBakes';
import { bakeOfSong, openBake, readBakeManifest, unpackBake } from './stageDesignBake';

const first = (m: ReadonlyMap<number, Uint8Array>) => Object.fromEntries([...m].map(([u, v]) => [u, v[0]]));

describe('a bake', () => {
  it('says at every second what each universe was last told, whichever way the playhead went', () => {
    const b = openBake(bakeBytes([[0, { 1: [10] }], [1, { 1: [20], 3: [7] }], [2.5, { 1: [30] }]]));
    expect(b.universes).toEqual([1, 3]);
    expect(b.frames).toBe(3);
    for (const [t, want] of [[0, { 1: 10 }], [0.99, { 1: 10 }], [1, { 1: 20, 3: 7 }], [2.5, { 1: 30, 3: 7 }], [999, { 1: 30, 3: 7 }], [0.5, { 1: 10 }], [-1, {}]] as const) expect(first(b.at(t)), String(t)).toEqual(want);
    expect(b.at(1).get(3)).toHaveLength(512);
  });

  it('is unpacked to exactly its size, or not at all', async () => {
    const { raw, packed } = await bakeFiles({ id: 's' }, [[0, { 1: [1] }]]);
    expect(await unpackBake(packed, raw.length)).toEqual(raw);
    await expect(unpackBake(packed, raw.length - 1)).rejects.toThrow('longer than it says');
    await expect(unpackBake(packed, raw.length + 1)).rejects.toThrow('shorter than it says');
  });

  it('is refused when it is damaged', () => {
    const good = bakeBytes([[0, { 1: [1] }], [1, { 1: [2] }]]);
    expect(() => openBake(good.subarray(0, good.length - 5))).toThrow('damaged');
    expect(() => openBake(good.subarray(0, 8 + 10 + 514 + 4))).toThrow('in the middle');
    expect(() => openBake(good.subarray(0, 8))).toThrow('empty');
    expect(() => openBake(new Uint8Array(40))).toThrow('not a DMX bake');
    expect(() => openBake(bakeBytes([[2, { 1: [1] }], [1, { 1: [2] }]]))).toThrow('damaged');      // its times run back
  });

  it('is known by its manifest, which names a file beside it and never a path', async () => {
    const { manifest } = await bakeFiles({ id: 's', name: 'Opener', audioSha256: 'a'.repeat(64) }, [[0, { 2: [1], 1: [1] }]]);
    expect(readBakeManifest(manifest)).toMatchObject({ song: { id: 's', name: 'Opener' }, universes: [1, 2], dmx: 's.bin' });
    for (const bad of [{ dmx: '..\\x.bin' }, { dmx: 'a/b.bin' }, { dmx: 'C:x.bin' }, { dmx: 's.exe' }, { sha256: 'x' }, { format: 'strukture.dmx-bake.2' }, { universes: [] }, { universes: [0, 'a'] }, { seconds: 0 }, { unpacked: 1e12 }, { song: null }]) {
      expect(readBakeManifest({ ...manifest, ...bad }), JSON.stringify(bad)).toBeNull();
    }
    for (const other of [null, [], 'x', { format: 'stage-design.link.1', url: 'http://127.0.0.1:1' }]) expect(readBakeManifest(other)).toBeNull();
  });

  it('belongs to the same audio, else to the same song, the newest first', async () => {
    const of = async (id: string, sha: string | null, made: string) => ({ manifest: readBakeManifest((await bakeFiles({ id, audioSha256: sha }, [[0, { 1: [1] }]], { made })).manifest)! });
    const a = 'a'.repeat(64), old = await of('x', a, '2026-01-01T00:00:00Z'), fresh = await of('y', a, '2026-02-01T00:00:00Z'), other = await of('z', null, '2026-03-01T00:00:00Z');
    expect(bakeOfSong([fresh, old, other], { id: 'q', fingerprint: { sha256: a } })).toBe(fresh);
    expect(bakeOfSong([fresh, old, other], { id: 'z' })).toBe(other);
    expect(bakeOfSong([fresh, old, other], { id: 'q' })).toBeNull();
    expect(bakeOfSong([fresh], null)).toBeNull();
  });
});
