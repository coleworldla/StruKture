import { sampleRangeExtrema } from './tempoViewport';

/** Keep a cold detail view bounded; whole-song views already have an analysed peak overview. */
const MAX_DETAIL_SAMPLES = 2_000_000;

export interface TimelineWaveformEnvelope {
  min: Float32Array;
  max: Float32Array;
  detail: boolean;
}

const amplitude = (value: number): number => Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;

function overviewAt(peaks: Float32Array, position: number): number {
  const index = Math.max(0, Math.min(peaks.length - 1, position));
  const left = Math.floor(index), fraction = index - left;
  const a = Math.abs(amplitude(peaks[left] ?? 0));
  const b = Math.abs(amplitude(peaks[Math.min(peaks.length - 1, left + 1)] ?? 0));
  return a + (b - a) * fraction;
}

/**
 * One exact min/max pair per visible display column, from the selected music buffer.
 * The BPM editor's weak tile cache amortises sample scans as playback pans the view;
 * no whole-file pyramid is built or retained here. Stereo combines channel extrema
 * instead of averaging channels, which would hide anti-phase or right-only audio.
 */
export function timelineWaveformEnvelope(
  peaks: Float32Array, duration: number, buffer: AudioBuffer | null | undefined,
  start: number, span: number, columns: number,
): TimelineWaveformEnvelope {
  const count = Math.max(1, Math.ceil(Number.isFinite(columns) ? columns : 1));
  const min = new Float32Array(count), max = new Float32Array(count);
  const channels = buffer?.numberOfChannels ?? 0;
  const detail = !!buffer && channels > 0 && buffer.sampleRate > 0 && span > 0
    && span * buffer.sampleRate * channels <= MAX_DETAIL_SAMPLES;
  if (!(duration > 0) || !Number.isFinite(duration) || !(span > 0) || !Number.isFinite(span) || !Number.isFinite(start)) return { min, max, detail: false };
  if (detail) {
    const samples = Array.from({ length: channels }, (_, channel) => buffer.getChannelData(channel));
    const step = span * buffer.sampleRate / count;
    const offset = start * buffer.sampleRate;
    for (let column = 0; column < count; column++) {
      const from = offset + column * step, to = offset + (column + 1) * step;
      let lo = 0, hi = 0;
      for (const channel of samples) {
        const pair = sampleRangeExtrema(channel, from, to);
        lo = Math.min(lo, pair[0]); hi = Math.max(hi, pair[1]);
      }
      min[column] = amplitude(lo); max[column] = amplitude(hi);
    }
  } else {
    const rate = Math.max(0, peaks.length - 1) / duration;
    const step = span * rate / count;
    for (let column = 0; column < count; column++) {
      const from = (start + column / count * span) * rate;
      const to = from + step;
      // Interpolation removes the coarse stair-steps while the decode is unavailable.
      // At overview scale include every covered peak, so narrow transients survive.
      let peak = overviewAt(peaks, from);
      if (step >= 1) {
        peak = Math.max(peak, overviewAt(peaks, to));
        for (let index = Math.max(0, Math.ceil(from)); index <= Math.min(peaks.length - 1, Math.floor(to)); index++) {
          peak = Math.max(peak, Math.abs(amplitude(peaks[index])));
        }
      }
      min[column] = -peak; max[column] = peak;
    }
  }
  return { min, max, detail };
}
