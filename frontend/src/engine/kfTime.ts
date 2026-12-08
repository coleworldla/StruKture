/**
 * KEYFRAMES' song time [0.24.0]: engine/songTime.ts with the live song under it — the active song's analysis, Settings'
 * frame rate and the song's TC offset, the numbers the transport's readout uses. The caller passes the format
 * (prefs.timeFormat, the TIME ▾ pick); nothing here decides it.
 *
 * It sits in the engine's import cycle (state, the app store, settings) and reads all of them when it is called, never
 * when it is loaded.
 */
import { E } from './state';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { formatTime, parseTimeEntry, TIME_FORMATS, type TimeCtx, type TimeEntry, type TimeFormat } from './songTime';

const r3 = (b: number) => Math.round(b * 1000) / 1000;

/** The song time of the active song, or null with no song loaded. */
export function kfTimeCtx(): TimeCtx | null {
  const A = E.A;
  if (!A) return null;
  const app = useApp.getState();
  return { A, fps: useSettings.getState().set.fps, tcOffset: app.songs[app.activeSong]?.tcOffset };
}

/** A beat in the format: '130.5' | '33.2.500' | '1:02.350' | '00:01:02:10' — plain beats with no song. */
export function kfTimeText(beat: number, fmt: TimeFormat): string {
  const ctx = kfTimeCtx();
  return ctx ? formatTime(beat, fmt, ctx) : String(r3(beat));
}

/** A beat as a caption says it: 'beat 130.5' | 'bar 33.2.500' | '1:02.350' | 'TC 00:01:02:10'. */
export function kfTimePhrase(beat: number, fmt: TimeFormat): string {
  const ctx = kfTimeCtx();
  if (!ctx) return `beat ${r3(beat)}`;
  const text = formatTime(beat, fmt, ctx);
  switch (fmt) {
    case 'barbeat': return `bar ${text}`;
    case 'seconds': return text;
    case 'tc': return `TC ${text}`;
    default: return `beat ${text}`;
  }
}

/** A beat as the LOG says it: the phrase, and the exact beat in brackets unless it already is one — Codex and MCP read beats. */
export function kfTimeLog(beat: number, fmt: TimeFormat): string {
  const phrase = kfTimePhrase(beat, fmt);
  return fmt === 'beats' || !kfTimeCtx() ? phrase : `${phrase} [beat ${r3(beat)}]`;
}

/** The label of a field that takes a time in the format: BEAT | BAR.BEAT | TIME | TC. */
export function kfFieldLabel(fmt: TimeFormat): 'BEAT' | 'BAR.BEAT' | 'TIME' | 'TC' {
  return (TIME_FORMATS.find((f) => f.fmt === fmt) ?? TIME_FORMATS[0]).field;
}

/**
 * A typed time for the active song (songTime.parseTimeEntry). With no song only what needs none reads: beats to move
 * by, and a plain beat in BEATS. A bar, a timecode or seconds waits for a song; what the grammar cannot read at all
 * is refused with the grammar, song or not.
 */
export function kfParseTime(text: string, fmt: TimeFormat): TimeEntry {
  const ctx = kfTimeCtx();
  if (ctx) return parseTimeEntry(text, fmt, ctx);
  const t = String(text ?? '').trim().replace(/−/g, '-');
  const none: TimeCtx = { A: { beatDur: 0.5, dur: 0, totalBeats: 0 }, fps: '30' };
  if (/^[+-]/.test(t) || (fmt === 'beats' && /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(t))) return parseTimeEntry(t, 'beats', none);
  if (/^[\d.]+$|^\d+\s*\||^\d+[:;]/.test(t)) return { ok: false, reason: 'no song loaded' };
  return parseTimeEntry(t, 'beats', none);
}
