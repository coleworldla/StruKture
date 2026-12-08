import { describe, expect, it } from 'vitest';
import { basename, dirname, extname, isAbsolutePath, join, safeFileName } from './paths';
import { MemoryFileStore } from './fsMemory';
import { b64ToF32, f32ToB64 } from './b64';
import { isFingerprintId, sha256Fallback, sha256Hex, songIdFromSha256 } from './hash';

describe('path helpers', () => {
  it('join / dirname / basename work for Windows and POSIX paths', () => {
    expect(join('C:\\Users\\me\\Documents\\StruKture', 'Projects', 'Show')).toBe('C:\\Users\\me\\Documents\\StruKture\\Projects\\Show');
    expect(join('/home/me/StruKture/', '/Songs/', 'Track')).toBe('/home/me/StruKture/Songs/Track');
    expect(dirname('C:\\a\\b\\c.struk')).toBe('C:\\a\\b');
    expect(dirname('/a/b/c.struk')).toBe('/a/b');
    expect(dirname('/c.struk')).toBe('/');
    expect(basename('C:\\a\\b\\Show.struk')).toBe('Show.struk');
    expect(basename('/a/b/Show.struk', true)).toBe('Show');
    expect(extname('song.WAV')).toBe('.wav');
    expect(isAbsolutePath('C:\\x')).toBe(true);
    expect(isAbsolutePath('/x')).toBe(true);
    expect(isAbsolutePath('Songs/x')).toBe(false);
  });

  it('safeFileName strips reserved characters and falls back', () => {
    expect(safeFileName('My Show: Night 1 / v2?')).toBe('My Show Night 1 v2');
    expect(safeFileName('  ...  ')).toBe('Untitled');
    expect(safeFileName('', 'Untitled song')).toBe('Untitled song');
    expect(safeFileName('x'.repeat(120)).length).toBe(80);
  });
});

describe('memory file store', () => {
  it('writes atomically with a rolling .bak, lists, stats, makes and removes folders', async () => {
    const f = new MemoryFileStore();
    await f.writeText('/StruKture/Songs/A/song.json', '{"v":1}');
    await f.writeText('/StruKture/Songs/A/song.json', '{"v":2}', true);
    expect(await f.readText('/StruKture/Songs/A/song.json')).toBe('{"v":2}');
    expect(await f.readText('/StruKture/Songs/A/song.json.bak')).toBe('{"v":1}');
    await f.mkdir('/StruKture/Songs/B');
    const ls = await f.list('/StruKture/Songs');
    expect(ls.map((e) => `${e.name}${e.isDir ? '/' : ''}`)).toEqual(['A/', 'B/']);
    expect((await f.stat('/StruKture/Songs/A/song.json')).isFile).toBe(true);
    expect((await f.stat('/StruKture/Songs/B')).isDir).toBe(true);
    expect((await f.stat('/StruKture/nope')).exists).toBe(false);
    await expect(f.readText('/StruKture/nope.json')).rejects.toThrow(/not found/);
    await f.remove('/StruKture/Songs/A');
    expect((await f.stat('/StruKture/Songs/A/song.json')).exists).toBe(false);
    expect((await f.specialPaths()).defaultHome).toBe('/Users/test/Documents/StruKture');
  });
});

describe('fingerprints and base64 floats', () => {
  it('sha256 matches the known digest of "abc" in both implementations', async () => {
    const bytes = new TextEncoder().encode('abc');
    const expected = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
    expect(await sha256Hex(bytes)).toBe(expected);
    expect(Array.from(sha256Fallback(bytes)).map((b) => b.toString(16).padStart(2, '0')).join('')).toBe(expected);
    // a multi-block message exercises the padding path of the fallback
    const big = new Uint8Array(1000).map((_, i) => i % 251);
    expect(Array.from(sha256Fallback(big)).map((b) => b.toString(16).padStart(2, '0')).join('')).toBe(await sha256Hex(big));
    expect(songIdFromSha256(expected)).toBe('song_ba7816bf8f01');
    expect(isFingerprintId('song_ba7816bf8f01')).toBe(true);
    expect(isFingerprintId('song_3_m1abc')).toBe(false);
  });

  it('Float32Array survives the base64 round trip', () => {
    const a = new Float32Array([0, 0.5, -1, 3.14159, 1e-7]);
    const b = b64ToF32(f32ToB64(a));
    expect(Array.from(b)).toEqual(Array.from(a));
    expect(b64ToF32(f32ToB64(new Float32Array(0))).length).toBe(0);
  });
});

describe('binary writes', () => {
  it('memory store keeps bytes as base64 so a MIDI export can be checked', async () => {
    const f = new MemoryFileStore();
    const bytes = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6]);
    await f.writeBinary('/StruKture/Songs/A/Midi/A.mid', bytes);
    const st = await f.stat('/StruKture/Songs/A/Midi/A.mid');
    expect(st.isFile).toBe(true);
    expect(await f.readText('/StruKture/Songs/A/Midi/A.mid')).toBe('b64:TVRoZAAAAAY=');
    expect((await f.list('/StruKture/Songs/A')).map((e) => e.name)).toEqual(['Midi']);
  });

  it('readBinary gives back the bytes writeBinary wrote, and a text file as its UTF-8 [0.40.0]', async () => {
    const f = new MemoryFileStore();
    const bytes = new Uint8Array([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0xff, 0x07, 0x80]);
    await f.writeBinary('/StruKture/Songs/A/Reaper/A markers.mid', bytes);
    expect(Array.from(await f.readBinary('/StruKture/Songs/A/Reaper/A markers.mid'))).toEqual(Array.from(bytes));
    await f.writeText('/in/show.rpp', '<REAPER_PROJECT 0.1 "Café"');
    expect(Array.from(await f.readBinary('/in/show.rpp'))).toEqual(Array.from(new TextEncoder().encode('<REAPER_PROJECT 0.1 "Café"')));
    await expect(f.readBinary('/in/none.mid')).rejects.toThrow(/not found/);
  });
});
