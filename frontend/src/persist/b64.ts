/** Float32Array ↔ base64 (little-endian) for the analysis cache. */

export function bytesToB64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function b64ToBytes(b64: string): Uint8Array {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function f32ToB64(a: Float32Array): string {
  const le = new Float32Array(a.length);
  le.set(a);
  return bytesToB64(new Uint8Array(le.buffer));
}

export function b64ToF32(b64: string): Float32Array {
  const bytes = b64ToBytes(b64);
  const buf = new ArrayBuffer(bytes.length - (bytes.length % 4));
  new Uint8Array(buf).set(bytes.subarray(0, buf.byteLength));
  return new Float32Array(buf);
}
