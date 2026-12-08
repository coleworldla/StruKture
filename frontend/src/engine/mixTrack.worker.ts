import { MixTracker, type MixOpts, type MixReport, type MixSong } from './mixTrack';
import { runMixBench, type BenchResult, type MixItem } from './mixBench';

/**
 * DECK SYNC › MIX off the UI thread: the recogniser slides seconds of the mix along every song of
 * the set list through the FFT, so it lives here. Imports the pure tracker and the bench, nothing
 * else — no store, no `E`.
 */
export type MixRequest =
  /** the set list as the recogniser knows it (sent again when songs or analyses change) */
  | { type: 'songs'; songs: MixSong[] }
  /** a new stream from the host: `period` seconds a frame; frame numbers count from `base` */
  | { type: 'start'; period: number; base: number; opts?: Partial<MixOpts> }
  | { type: 'frames'; frames: Float32Array; first: number }
  /** the DJ's tempo moved by this factor (Ableton Link): every hypothesis runs at the new speed from now */
  | { type: 'tempo'; k: number }
  | { type: 'stop' }
  /** MIX TEST: a made mix (mono) run through the live path against the set list */
  | { type: 'bench'; pcm: Float32Array; sampleRate: number; items: MixItem[]; songs: MixSong[]; opts?: Partial<MixOpts> };

export type MixMessage =
  | { type: 'report'; report: MixReport }
  | { type: 'bench'; result: BenchResult }
  | { type: 'error'; message: string };

const scope = self as unknown as { onmessage: ((event: MessageEvent<MixRequest>) => void) | null; postMessage: (message: MixMessage) => void };

let songs: MixSong[] = [];
let tracker: MixTracker | null = null;
let base = 0;

scope.onmessage = (event) => {
  const r = event.data;
  try {
    if (r.type === 'songs') {
      songs = r.songs;
      tracker?.setSongs(songs);
    } else if (r.type === 'start') {
      tracker = new MixTracker(songs, r.period, r.opts);
      base = r.base;
    } else if (r.type === 'frames') {
      if (!tracker) return;
      tracker.push(r.frames, r.first - base);
      scope.postMessage({ type: 'report', report: tracker.step() });
    } else if (r.type === 'tempo') {
      tracker?.scaleRate(r.k);
    } else if (r.type === 'stop') {
      tracker = null;
    } else if (r.type === 'bench') {
      const dur = r.pcm.length / r.sampleRate;
      scope.postMessage({ type: 'bench', result: runMixBench({ pcm: r.pcm, sampleRate: r.sampleRate, items: r.items, dur }, r.songs, r.opts) });
    }
  } catch (error) {
    scope.postMessage({ type: 'error', message: (error as Error)?.message || 'The mix recogniser failed.' });
  }
};
