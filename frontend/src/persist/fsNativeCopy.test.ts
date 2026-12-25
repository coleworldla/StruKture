/** Song audio into the song library over the host's bridge [0.65.4]: a copy is one call, a dropped file goes in pieces. */
import { beforeEach, describe, expect, it } from 'vitest';
import { registerMock } from '@/bridge/juce';
import { b64ToBytes } from './b64';
import { BLOB_PIECE_BYTES, NativeFileStore } from './fsNative';

const calls: { name: string; args: unknown[] }[] = [];
let fail = '';
for (const name of ['fsCopyFile', 'fsAppendPartial', 'fsRemove']) {
  registerMock(name, (args: unknown[]) => {
    calls.push({ name, args });
    if (name === fail) return { ok: false, error: 'not enough room on the drive' };
    return name === 'fsCopyFile' ? { ok: true, bytes: 42 } : { ok: true };
  });
}

const SHA = 'a'.repeat(64);
/** a file the page holds, as the browser gives it (jsdom's own Blob reads no bytes) */
function blobOf(bytes: Uint8Array): Blob {
  const at = (from: number, to: number) => { const out = new ArrayBuffer(Math.min(to, bytes.length) - from); new Uint8Array(out).set(bytes.subarray(from, to)); return out; };
  return { size: bytes.length, slice: (from: number, to: number) => ({ arrayBuffer: async () => at(from, to) }) } as unknown as Blob;
}

beforeEach(() => { calls.length = 0; fail = ''; });

describe('the native file store', () => {
  it('copies a file in one call, with the hash it must have', async () => {
    expect(await new NativeFileStore().copyFile('D:\\in\\a.wav', 'C:\\lib\\Source\\a.wav', SHA)).toBe(42);
    expect(calls).toEqual([{ name: 'fsCopyFile', args: ['D:\\in\\a.wav', 'C:\\lib\\Source\\a.wav', SHA] }]);
  });

  it('sends a dropped file in pieces, then has the host check it and give it its name', async () => {
    const bytes = new Uint8Array(BLOB_PIECE_BYTES * 2 + 5).map((_, i) => (i * 7) & 255);
    await new NativeFileStore().writeBlob('C:\\lib\\Source\\a.wav', blobOf(bytes), SHA);
    const pieces = calls.filter((c) => c.name === 'fsAppendPartial');
    expect(pieces.map((c) => [c.args[0], c.args[2]])).toEqual([0, BLOB_PIECE_BYTES, BLOB_PIECE_BYTES * 2].map((at) => ['C:\\lib\\Source\\a.wav.partial', at]));
    const sent = pieces.flatMap((c) => [...b64ToBytes(String(c.args[1]))]);
    expect(sent.length).toBe(bytes.length);
    expect(sent.every((b, i) => b === bytes[i])).toBe(true);
    expect(calls.at(-1)).toEqual({ name: 'fsCopyFile', args: ['C:\\lib\\Source\\a.wav.partial', 'C:\\lib\\Source\\a.wav', SHA, true] });
  });

  it('a piece that cannot be written leaves nothing behind, and says why', async () => {
    fail = 'fsAppendPartial';
    await expect(new NativeFileStore().writeBlob('C:\\lib\\a.wav', blobOf(new Uint8Array(10)), SHA)).rejects.toThrow('not enough room on the drive');
    expect(calls.map((c) => c.name)).toEqual(['fsAppendPartial', 'fsRemove']);
  });
});
