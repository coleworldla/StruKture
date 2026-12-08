/** Audio-time viewport; zooming never changes analysis In/Out or the tempo map. */
export type TempoView = [number, number];
export const MIN_TEMPO_VIEW_SECONDS = 0.05;

export function tempoViewAt(duration: number, start: number, span: number): TempoView {
  const dur = Number.isFinite(duration) && duration > 0 ? duration : MIN_TEMPO_VIEW_SECONDS;
  const size = Math.max(Math.min(MIN_TEMPO_VIEW_SECONDS, dur), Math.min(dur, Number.isFinite(span) ? span : dur));
  const lo = Math.max(0, Math.min(dur - size, Number.isFinite(start) ? start : 0));
  return [lo, lo + size];
}

export function zoomTempoView(view: TempoView, duration: number, factor: number, fraction = 0.5): TempoView {
  if (!Number.isFinite(factor) || factor <= 0) return view;
  const f = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0.5));
  const oldSpan = view[1] - view[0], anchor = view[0] + oldSpan * f;
  const [, size] = tempoViewAt(duration, 0, oldSpan / factor);
  return tempoViewAt(duration, anchor - size * f, size);
}

const SAMPLE_BLOCK = 64;
const SAMPLE_TILE = 4096;
const MAX_SAMPLE_TILES = 4096;
type SampleTileCache = Map<number, Float32Array>;
// Decoded PCM is immutable; changing the song/channel supplies another array.
// Cache only visited tiles, at most 2 MiB of min/max pairs per live channel (4096 tiles of 128 floats; ~2.5 MiB with
// the per-array overhead) — 380 s of 44.1 kHz audio, so the BPM editor's 20–45 s detail views jumping about a song
// reuse their tiles (512 tiles held ~47.5 s, so two far-apart views evicted each other's). A tile is 1/32 the size
// of the samples it summarises, so a full cache costs about 3% of the audio it covers.
// Weak keys let unloading a song release its cache along with its audio.
const waveformTiles = new WeakMap<Float32Array, SampleTileCache>();

function sampleTile(samples: Float32Array, cache: SampleTileCache, index: number): Float32Array {
  let tile = cache.get(index);
  if (tile) cache.delete(index);
  else {
    tile = new Float32Array(SAMPLE_TILE / SAMPLE_BLOCK * 2);
    const start = index * SAMPLE_TILE;
    for (let block = 0; block < SAMPLE_TILE / SAMPLE_BLOCK; block++) {
      let min = 0, max = 0;
      const from = start + block * SAMPLE_BLOCK, to = Math.min(samples.length, from + SAMPLE_BLOCK);
      for (let j = from; j < to; j++) {
        const value = samples[j] || 0;
        min = Math.min(min, value); max = Math.max(max, value);
      }
      tile[block * 2] = min; tile[block * 2 + 1] = max;
    }
    if (cache.size >= MAX_SAMPLE_TILES) cache.delete(cache.keys().next().value!);
  }
  cache.set(index, tile);
  return tile;
}

/** Combine exact cached blocks and scan partial edges without including outside samples. */
function sampleExtrema(samples: Float32Array, cache: SampleTileCache, from: number, to: number): [number, number] {
  let min = 0, max = 0;
  const blockStart = Math.min(to, Math.ceil(from / SAMPLE_BLOCK) * SAMPLE_BLOCK);
  const blockEnd = Math.max(blockStart, Math.floor(to / SAMPLE_BLOCK) * SAMPLE_BLOCK);
  for (let j = from; j < blockStart; j++) {
    const value = samples[j] || 0;
    min = Math.min(min, value); max = Math.max(max, value);
  }
  let position = blockStart;
  while (position < blockEnd) {
    const index = Math.floor(position / SAMPLE_TILE), tile = sampleTile(samples, cache, index);
    const end = Math.min(blockEnd, (index + 1) * SAMPLE_TILE);
    for (; position < end; position += SAMPLE_BLOCK) {
      const offset = (position - index * SAMPLE_TILE) / SAMPLE_BLOCK * 2;
      min = Math.min(min, tile[offset]); max = Math.max(max, tile[offset + 1]);
    }
  }
  for (let j = blockEnd; j < to; j++) {
    const value = samples[j] || 0;
    min = Math.min(min, value); max = Math.max(max, value);
  }
  return [min, max];
}

/** The tile-cached min/max of samples [from, to) — KEYFRAMES' music strip reads the same tiles the BPM editor
 * builds, so a column costs its two partial edges plus one read per cached 64-sample block. The range is clamped
 * to the array; an empty range is [0, 0]. */
export function sampleRangeExtrema(samples: Float32Array, from: number, to: number): [number, number] {
  const lo = Math.max(0, Math.floor(from)), hi = Math.min(samples.length, Math.ceil(to));
  if (!(hi > lo)) return [0, 0];
  let cache = waveformTiles.get(samples);
  if (!cache) { cache = new Map(); waveformTiles.set(samples, cache); }
  return sampleExtrema(samples, cache, lo, hi);
}

/** Exact sample min/max in detailed views; precomputed peaks keep whole-song views cheap. */
export function tempoWaveformPath(peaks: Float32Array, duration: number, buffer: AudioBuffer | null | undefined, view: TempoView): { path: string; detail: boolean } {
  const [lo, hi] = view, span = hi - lo;
  const detail = !!buffer && span * buffer.sampleRate <= 2_000_000;
  const samples = detail ? buffer!.getChannelData(0) : peaks;
  const rate = detail ? buffer!.sampleRate : peaks.length / duration;
  let cache: SampleTileCache | undefined;
  if (detail) {
    cache = waveformTiles.get(samples);
    if (!cache) { cache = new Map(); waveformTiles.set(samples, cache); }
  }
  const points: string[] = [];
  for (let i = 0; i < 1000; i++) {
    const from = Math.max(0, Math.floor((lo + i / 1000 * span) * rate));
    const to = Math.min(samples.length, Math.max(from + 1, Math.ceil((lo + (i + 1) / 1000 * span) * rate)));
    let min = 0, max = 0;
    if (cache) [min, max] = sampleExtrema(samples, cache, from, to);
    else for (let j = from; j < to; j++) { const value = samples[j] || 0; min = Math.min(min, value); max = Math.max(max, value); }
    if (!detail) { max = Math.max(max, -min); min = -max; }
    const y1 = 68 - Math.min(1, max) * 33, y2 = 68 - Math.max(-1, min) * 33;
    points.push(`M${i},${y1.toFixed(2)}V${y2.toFixed(2)}`);
  }
  return { path: points.join(''), detail };
}
