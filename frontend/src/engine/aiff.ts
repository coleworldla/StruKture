/**
 * AIFF / AIFF-C decoder. Chromium's decodeAudioData has no AIFF demuxer
 * (WebView2 reports "Unable to decode audio data"), so `.aif` / `.aiff`
 * files are parsed here: PCM 8–32 bit big-endian ('NONE' / 'twos' /
 * 'in24' / 'in32'), little-endian 'sowt', IEEE float 'fl32' / 'fl64' and
 * unsigned 'raw '. Compressed AIFF-C (ima4, ulaw, alaw, …) is refused with a
 * clear message. Pure and import-free so it runs in tests without an
 * AudioContext.
 */

export interface DecodedPcm {
  sampleRate: number;
  numberOfChannels: number;
  /** frames per channel */
  length: number;
  channels: Float32Array[];
}

const tag = (dv: DataView, at: number): string => String.fromCharCode(dv.getUint8(at), dv.getUint8(at + 1), dv.getUint8(at + 2), dv.getUint8(at + 3));

/** True for a FORM/AIFF or FORM/AIFC container (12-byte header check, buffer untouched). */
export function isAiff(bytes: ArrayBuffer): boolean {
  if (bytes.byteLength < 12) return false;
  const dv = new DataView(bytes);
  if (tag(dv, 0) !== 'FORM') return false;
  const form = tag(dv, 8);
  return form === 'AIFF' || form === 'AIFC';
}

/** 80-bit IEEE 754 extended (SANE) → number, the sample-rate encoding used by COMM. */
export function readExtended80(dv: DataView, at: number): number {
  const b0 = dv.getUint16(at);
  const sign = b0 & 0x8000 ? -1 : 1;
  const exp = b0 & 0x7fff;
  const hi = dv.getUint32(at + 2);
  const lo = dv.getUint32(at + 6);
  if (exp === 0 && hi === 0 && lo === 0) return 0;
  const mant = hi * 2 ** 32 + lo; // explicit integer bit at 2^63
  return sign * mant * 2 ** (exp - 16383 - 63);
}

export function parseAiff(bytes: ArrayBuffer): DecodedPcm {
  if (!isAiff(bytes)) throw new Error('not an AIFF file');
  const dv = new DataView(bytes);
  const aifc = tag(dv, 8) === 'AIFC';
  let numChannels = 0; let numFrames = 0; let bits = 0; let sampleRate = 0;
  let compression = 'NONE';
  let ssnd: { start: number; end: number } | null = null;
  let pos = 12;
  while (pos + 8 <= dv.byteLength) {
    const id = tag(dv, pos);
    const size = dv.getUint32(pos + 4);
    const body = pos + 8;
    if (id === 'COMM') {
      numChannels = dv.getInt16(body);
      numFrames = dv.getUint32(body + 2);
      bits = dv.getInt16(body + 6);
      sampleRate = readExtended80(dv, body + 8);
      if (aifc && size >= 22) compression = tag(dv, body + 18);
    } else if (id === 'SSND') {
      const offset = dv.getUint32(body);
      const start = body + 8 + offset;
      ssnd = { start, end: Math.min(dv.byteLength, body + size) };
    }
    pos = body + size + (size & 1);
  }
  if (!numChannels || !sampleRate) throw new Error('AIFF: missing COMM chunk');
  if (!ssnd) throw new Error('AIFF: missing SSND chunk');
  const comp = compression.toLowerCase();
  const littleEndian = comp === 'sowt';
  const float = comp === 'fl32' || comp === 'fl64';
  const unsigned = comp === 'raw ';
  if (!(comp === 'none' || comp === 'twos' || comp === 'in24' || comp === 'in32' || littleEndian || float || unsigned)) {
    throw new Error(`AIFF-C compression "${compression.trim()}" is not supported — export the file as PCM AIFF or WAV`);
  }
  if (float) bits = comp === 'fl32' ? 32 : 64;
  const bytesPer = Math.max(1, Math.ceil(bits / 8));
  const frameBytes = bytesPer * numChannels;
  const available = Math.floor((ssnd.end - ssnd.start) / frameBytes);
  const length = numFrames > 0 ? Math.min(numFrames, available) : available;
  const channels: Float32Array[] = [];
  for (let c = 0; c < numChannels; c++) channels.push(new Float32Array(length));
  const full = 2 ** (bytesPer * 8 - 1); // samples are left-justified in their bytes
  let at = ssnd.start;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      let v: number;
      if (float) v = bytesPer === 4 ? dv.getFloat32(at) : dv.getFloat64(at);
      else if (unsigned) v = (dv.getUint8(at) - 128) / 128;
      else {
        let n = 0;
        if (littleEndian) for (let k = bytesPer - 1; k >= 0; k--) n = n * 256 + dv.getUint8(at + k);
        else for (let k = 0; k < bytesPer; k++) n = n * 256 + dv.getUint8(at + k);
        if (n >= full) n -= full * 2;
        v = n / full;
      }
      channels[c][i] = v;
      at += bytesPer;
    }
  }
  return { sampleRate, numberOfChannels: numChannels, length, channels };
}

/** Decoded PCM → AudioBuffer on the given context. */
export function pcmToAudioBuffer(pcm: DecodedPcm, ctx: BaseAudioContext): AudioBuffer {
  const b = ctx.createBuffer(pcm.numberOfChannels, Math.max(1, pcm.length), pcm.sampleRate);
  for (let c = 0; c < pcm.numberOfChannels; c++) b.copyToChannel(pcm.channels[c] as Float32Array<ArrayBuffer>, c);
  return b;
}

/** Encoder for tests and tools: PCM AIFF (big-endian ints) or AIFF-C ('sowt' / 'fl32'). */
export function encodeAiff(channels: Float32Array[], sampleRate: number, opts: { bits?: 8 | 16 | 24 | 32; compression?: 'NONE' | 'sowt' | 'fl32' } = {}): ArrayBuffer {
  const comp = opts.compression || 'NONE';
  const bits = comp === 'fl32' ? 32 : (opts.bits || 16);
  const bytesPer = bits / 8;
  const ch = channels.length; const n = channels[0]?.length || 0;
  const aifc = comp !== 'NONE';
  const commSize = aifc ? 18 + 4 + 2 : 18; // + compression type + empty pstring (2 bytes: len 0 + pad)
  const dataBytes = n * ch * bytesPer;
  const ssndSize = 8 + dataBytes;
  const fverSize = aifc ? 12 : 0;
  const total = 12 + fverSize + (8 + commSize) + (8 + ssndSize) + (ssndSize & 1);
  const buf = new ArrayBuffer(total);
  const dv = new DataView(buf);
  const put = (at: number, s: string) => { for (let i = 0; i < 4; i++) dv.setUint8(at + i, s.charCodeAt(i)); };
  put(0, 'FORM'); dv.setUint32(4, total - 8); put(8, aifc ? 'AIFC' : 'AIFF');
  let pos = 12;
  if (aifc) { put(pos, 'FVER'); dv.setUint32(pos + 4, 4); dv.setUint32(pos + 8, 0xa2805140); pos += 12; }
  put(pos, 'COMM'); dv.setUint32(pos + 4, commSize);
  dv.setInt16(pos + 8, ch); dv.setUint32(pos + 10, n); dv.setInt16(pos + 14, bits);
  // 80-bit extended sample rate
  let e = 16383 + 63; let m = sampleRate;
  while (m >= 2 ** 64) { m /= 2; e++; }
  while (m < 2 ** 63) { m *= 2; e--; }
  dv.setUint16(pos + 16, e); dv.setUint32(pos + 18, Math.floor(m / 2 ** 32)); dv.setUint32(pos + 22, m % 2 ** 32);
  if (aifc) { put(pos + 26, comp); dv.setUint8(pos + 30, 0); dv.setUint8(pos + 31, 0); }
  pos += 8 + commSize;
  put(pos, 'SSND'); dv.setUint32(pos + 4, ssndSize); dv.setUint32(pos + 8, 0); dv.setUint32(pos + 12, 0);
  let at = pos + 16;
  const full = 2 ** (bits - 1);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < ch; c++) {
      const v = Math.max(-1, Math.min(1, channels[c][i]));
      if (comp === 'fl32') dv.setFloat32(at, v);
      else {
        let s = Math.max(-full, Math.min(full - 1, Math.round(v * full)));
        if (s < 0) s += full * 2;
        if (comp === 'sowt') for (let k = 0; k < bytesPer; k++) { dv.setUint8(at + k, s % 256); s = Math.floor(s / 256); }
        else for (let k = bytesPer - 1; k >= 0; k--) { dv.setUint8(at + k, s % 256); s = Math.floor(s / 256); }
      }
      at += bytesPer;
    }
  }
  return buf;
}
