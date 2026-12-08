/**
 * WEB REMOTE phone page [0.44.0] — the pure pieces: what the snapshot means on a phone (the section now and next, the
 * countdown, the position between two polls), the time format, the song before and after, a phone's name. No DOM, no
 * fetch; the page (RemoteApp.tsx) and the tests use them.
 */
import type { RemoteSnapshot } from '@/engine/webRemoteSnapshot';

export type { RemoteSnapshot };

/** m:ss.t (or h:mm:ss.t past an hour); '—' for no number */
export function clock(sec: number, tenths = true): string {
  if (!Number.isFinite(sec)) return '—';
  const neg = sec < 0;
  let s = Math.abs(sec);
  const h = Math.floor(s / 3600);
  s -= h * 3600;
  const m = Math.floor(s / 60);
  s -= m * 60;
  const whole = Math.floor(s);
  const t = Math.floor((s - whole) * 10 + 1e-6);
  const ss = String(whole).padStart(2, '0') + (tenths ? `.${t}` : '');
  return `${neg ? '−' : ''}${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${ss}`;
}

/**
 * The playhead now: the snapshot's position, run on by the time since it arrived while playing (the phone's own clock
 * between two polls — the next poll corrects it), never past the end.
 */
export function positionNow(s: RemoteSnapshot, receivedAt: number, at: number): number {
  const t = s.transport;
  if (!t.playing) return t.positionSec;
  const run = t.positionSec + Math.max(0, Math.min(2000, at - receivedAt)) / 1000 * (t.rateV > 0 ? t.rateV / 100 : 1);
  return t.durationSec > 0 ? Math.min(run, t.durationSec) : run;
}

export interface SectionNow { index: number; name: string; next: string | null; nextIn: number | null; progress: number }

/** The section the playhead is in, the next one and the seconds to it (null at the last). */
export function sectionAt(sections: RemoteSnapshot['sections'], pos: number): SectionNow | null {
  if (!sections.length) return null;
  let i = sections.findIndex((s) => pos >= s.start && pos < s.end);
  if (i < 0) i = pos < sections[0].start ? 0 : sections.length - 1;
  const s = sections[i];
  const n = sections[i + 1];
  const len = s.end - s.start;
  return { index: i, name: s.name, next: n ? n.name : null, nextIn: n ? Math.max(0, n.start - pos) : null, progress: len > 0 ? Math.max(0, Math.min(1, (pos - s.start) / len)) : 0 };
}

/** The song id before (-1) or after (+1) the active one in the set list, or null at an end. */
export function neighbourSong(s: RemoteSnapshot, step: -1 | 1): { id: string; name: string } | null {
  // PREV / NEXT SONG step over FILLER slots [0.58.0]: the SET LIST tab starts one
  let i = s.active + step;
  while (i >= 0 && i < s.songs.length && s.songs[i].filler) i += step;
  const song = i >= 0 ? s.songs[i] : undefined;
  return song ? { id: song.id, name: song.name } : null;
}

/** The cue the playhead last passed (index), -1 before the first. */
export function cueAt(cues: RemoteSnapshot['cues'], pos: number): number {
  let at = -1;
  for (let i = 0; i < cues.length; i++) if (cues[i].t <= pos + 0.05) at = i; else break;
  return at;
}

/** A name for this phone from its browser ("iPhone", "iPad", "Android phone"), the user can change it before pairing. */
export function phoneNameFrom(userAgent: string): string {
  if (/iPad/i.test(userAgent)) return 'iPad';
  if (/iPhone/i.test(userAgent)) return 'iPhone';
  if (/Android/i.test(userAgent)) return /Mobile/i.test(userAgent) ? 'Android phone' : 'Android tablet';
  if (/Macintosh/i.test(userAgent)) return 'Mac';
  if (/Windows/i.test(userAgent)) return 'Windows browser';
  return 'Browser';
}

/** The phone's name as a header carries it: printable ASCII only, at most 32. */
export function headerName(name: string): string {
  return name.replace(/[^\x20-\x7e]/g, '').trim().slice(0, 32);
}

/** What the host's refusal means, for the phone's screen. */
export function errorText(code: string, retryAfterSec?: number): string {
  switch (code) {
    case 'wrong-pin': return 'Wrong PIN — check Settings › WEB REMOTE › SHOW PIN on the show computer.';
    case 'locked': return `Too many wrong PINs — try again in ${retryAfterSec ?? 60} s.`;
    case 'pin-retired': return 'That PIN no longer pairs — press NEW PIN in Settings › WEB REMOTE on the show computer.';
    case 'view-only': return 'This phone is VIEW ONLY — Settings › WEB REMOTE › Phones may: CONTROL on the show computer.';
    case 'too-fast': return 'Too many presses at once — wait a moment.';
    case 'timeout': return 'StruKture did not answer in time — check the show computer.';
    case 'no-page': return 'StruKture\'s window is not ready — try again in a moment.';
    case 'other-network': return 'This phone is not on the show network the remote listens on.';
    case 'unpaired': return 'This phone is not paired — type the PIN.';
    default: return code ? `Refused: ${code}` : 'No answer from StruKture.';
  }
}

/** A tone for SHOW CHECK's verdict. */
export function verdictTone(v: string | null | undefined): 'ok' | 'warn' | 'bad' | 'idle' {
  return v === 'OK' ? 'ok' : v === 'NEEDS ATTENTION' ? 'warn' : v === 'NOT READY' ? 'bad' : 'idle';
}
