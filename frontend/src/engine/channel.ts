/**
 * Per-song audio channel. Clients often deliver a stereo file with the music on
 * one channel and LTC timecode on the other. A song can then play and analyse
 * from the music channel only (a mono buffer built from L or R), and the other
 * channel can be read for its timecode (engine/ltc.ts → the song's TC offset).
 * The decoded stereo stays aside so switching back needs no re-decode.
 */
import type { SongData } from './state';

export type SongChannel = 'stereo' | 'left' | 'right';

export const SONG_CHANNELS: { id: SongChannel; label: string; title: string }[] = [
  { id: 'left', label: 'L', title: 'music on the LEFT channel only — plays and analyses a mono mix of L (timecode expected on R)' },
  { id: 'stereo', label: 'ST', title: 'both channels (default)' },
  { id: 'right', label: 'R', title: 'music on the RIGHT channel only — plays and analyses a mono mix of R (timecode expected on L)' },
];

export function songChannel(song: { channel?: string } | undefined | null): SongChannel {
  return song?.channel === 'left' || song?.channel === 'right' ? song.channel : 'stereo';
}

export function channelLabel(ch: SongChannel): string {
  return ch === 'left' ? 'left channel' : ch === 'right' ? 'right channel' : 'stereo';
}

/** A mono buffer of `length` samples (a plain object with the AudioBuffer read API where the Web Audio class is missing, e.g. tests). */
function makeMono(length: number, sampleRate: number): AudioBuffer {
  if (typeof AudioBuffer !== 'undefined') {
    try { return new AudioBuffer({ length, sampleRate, numberOfChannels: 1 }); } catch { /* fall through */ }
  }
  const data = new Float32Array(length);
  const shim = {
    length, sampleRate, numberOfChannels: 1, duration: length / sampleRate,
    getChannelData: () => data,
    copyFromChannel: (dst: Float32Array, _ch: number, start = 0) => { dst.set(data.subarray(start, start + dst.length)); },
    copyToChannel: (src: Float32Array, _ch: number, start = 0) => { data.set(src, start); },
  };
  return shim as unknown as AudioBuffer;
}

/** A mono AudioBuffer holding one channel of `buf` (`buf` itself when it is mono already). */
export function monoFromChannel(buf: AudioBuffer, ch: 'left' | 'right'): AudioBuffer {
  if (buf.numberOfChannels < 2) return buf;
  const idx = ch === 'right' ? 1 : 0;
  const out = makeMono(buf.length, buf.sampleRate);
  out.getChannelData(0).set(buf.getChannelData(idx));
  return out;
}

/** Fresh decode: forget any channel work done on the previous buffer. */
export function setDecoded(d: SongData, buffer: AudioBuffer | null): void {
  d.buffer = buffer;
  d.stereo = undefined;
  d.tcBuffer = undefined;
  d.tcBufferSide = undefined;
  d.channelApplied = undefined;
}

/**
 * Make `d.buffer` match the song's channel choice. Returns true when the
 * buffer changed (the analysis then no longer matches it).
 */
export function applySongChannel(song: { channel?: string } | undefined, d: SongData): boolean {
  const want = songChannel(song);
  // the original decode: the stereo we set aside, or a buffer that has not been reduced yet
  const base = d.stereo && d.stereo.numberOfChannels > 1 ? d.stereo : d.buffer;
  if (!base) return false;
  if (typeof base.getChannelData !== 'function' || !(base.numberOfChannels >= 1)) { d.channelApplied = want; return false; } // a placeholder buffer (tests)
  if (want === 'stereo') {
    if (d.buffer === base && !d.stereo) { d.channelApplied = 'stereo'; return false; }
    d.buffer = base; d.stereo = undefined; d.channelApplied = 'stereo';
    return true;
  }
  if (base.numberOfChannels < 2) {
    // a mono file has nothing to pick from; the choice only matters for the timecode read
    d.stereo = undefined; d.channelApplied = want;
    if (d.buffer !== base) { d.buffer = base; return true; }
    return false;
  }
  if (d.stereo === base && d.channelApplied === want && d.buffer && d.buffer.numberOfChannels === 1) return false;
  d.stereo = base;
  d.buffer = monoFromChannel(base, want);
  d.channelApplied = want;
  return true;
}

/**
 * The channel(s) where a client would have put timecode, most likely first:
 * the one that is NOT the music. A stereo song offers both (the decoder says
 * which one carries LTC).
 */
export function timecodeChannels(song: { channel?: string } | undefined, d: SongData): { ch: 'left' | 'right'; data: Float32Array; sampleRate: number }[] {
  const base = d.stereo && d.stereo.numberOfChannels > 1 ? d.stereo : d.buffer;
  if (!base) return [];
  if (base.numberOfChannels < 2) return [{ ch: 'left', data: base.getChannelData(0), sampleRate: base.sampleRate }];
  const want = songChannel(song);
  const order: ('left' | 'right')[] = want === 'left' ? ['right'] : want === 'right' ? ['left'] : ['right', 'left'];
  return order.map((ch) => ({ ch, data: base.getChannelData(ch === 'right' ? 1 : 0), sampleRate: base.sampleRate }));
}
