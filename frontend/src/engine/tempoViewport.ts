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
// Cache only visited tiles, at most 3 MiB of min / max / sum of squares per live channel (4096 tiles of 192 floats) —
// 380 s of 44.1 kHz audio, so the BPM editor's 20–45 s detail views jumping about a song reuse their tiles (512 tiles
// held ~47.5 s, so two far-apart views evicted each other's). A full cache costs about 5% of the audio it covers.
// Weak keys let unloading a song release its cache along with its audio.
const waveformTiles = new WeakMap<Float32Array, SampleTileCache>();

function sampleTile(samples: Float32Array, cache: SampleTileCache, index: number): Float32Array {
  let tile = cache.get(index);
  if (tile) cache.delete(index);
  else {
    tile = new Float32Array(SAMPLE_TILE / SAMPLE_BLOCK * 3);
    const start = index * SAMPLE_TILE;
    for (let block = 0; block < SAMPLE_TILE / SAMPLE_BLOCK; block++) {
      let min = 0, max = 0, sq = 0;
      const from = start + block * SAMPLE_BLOCK, to = Math.min(samples.length, from + SAMPLE_BLOCK);
      for (let j = from; j < to; j++) {
        const value = samples[j] || 0;
        if (value < min) min = value; else if (value > max) max = value;
        sq += value * value;
      }
      tile[block * 3] = min; tile[block * 3 + 1] = max; tile[block * 3 + 2] = sq;
    }
    if (cache.size >= MAX_SAMPLE_TILES) cache.delete(cache.keys().next().value!);
  }
  cache.set(index, tile);
  return tile;
}

/** Samples [from, to): their lowest and highest (0 counted in) and their mean square. Exact, from cached 64-sample
 * blocks and the two partial edges (songWaveform.ts). The range is clamped to the array; an empty one is [0, 0, 0]. */
export function sampleRange(samples: Float32Array, from: number, to: number): [min: number, max: number, meanSquare: number] {
  const lo = Math.max(0, Math.floor(from)), hi = Math.min(samples.length, Math.ceil(to));
  if (!(hi > lo)) return [0, 0, 0];
  let cache = waveformTiles.get(samples);
  if (!cache) { cache = new Map(); waveformTiles.set(samples, cache); }
  let min = 0, max = 0, sq = 0;
  const scan = (a: number, b: number) => {
    for (let j = a; j < b; j++) {
      const value = samples[j] || 0;
      if (value < min) min = value; else if (value > max) max = value;
      sq += value * value;
    }
  };
  const blockStart = Math.min(hi, Math.ceil(lo / SAMPLE_BLOCK) * SAMPLE_BLOCK);
  const blockEnd = Math.max(blockStart, Math.floor(hi / SAMPLE_BLOCK) * SAMPLE_BLOCK);
  scan(lo, blockStart);
  let position = blockStart;
  while (position < blockEnd) {
    const index = Math.floor(position / SAMPLE_TILE), tile = sampleTile(samples, cache, index);
    const end = Math.min(blockEnd, (index + 1) * SAMPLE_TILE);
    for (; position < end; position += SAMPLE_BLOCK) {
      const offset = (position - index * SAMPLE_TILE) / SAMPLE_BLOCK * 3;
      if (tile[offset] < min) min = tile[offset];
      if (tile[offset + 1] > max) max = tile[offset + 1];
      sq += tile[offset + 2];
    }
  }
  scan(blockEnd, hi);
  return [min, max, sq / (hi - lo)];
}
