/**
 * rekordbox collection XML (rekordbox › File › Export Collection in xml format) — the public
 * format Pioneer DJ documents: DJ_PLAYLISTS › COLLECTION › TRACK with the file Location, the
 * beat grid (TEMPO: Inizio = beat time in s, Bpm, Battito = its place in the bar) and the
 * cues (POSITION_MARK: Num -1 = memory cue, 0-7 = hot cue A-H; Type 4 = loop).
 * DECK SYNC uses it to link set-list songs to the tracks the DJ prepared, before any player is on.
 */
import type { TempoRange } from './tempoMap';

export interface RbTempo { inizio: number; bpm: number; metro: string; battito: number }
/** a POSITION_MARK; `color` the colour rekordbox shows the cue in (Red / Green / Blue, '#rrggbb'), null when it has none [0.40.0] */
export interface RbMark { name: string; type: number; start: number; end: number | null; num: number; color: string | null }
export interface RbTrack {
  id: string;
  name: string;
  artist: string;
  album: string;
  /** seconds */
  totalTime: number;
  bpm: number;
  /** the Location attribute as written (file://localhost/…) */
  location: string;
  /** Location as a local path */
  path: string;
  tonality: string;
  tempos: RbTempo[];
  marks: RbMark[];
}
export interface RbCollection { product: string; version: string; tracks: RbTrack[] }

const num = (v: string | null, fallback = 0): number => {
  const n = Number(v);
  return v != null && v !== '' && Number.isFinite(n) ? n : fallback;
};

/** `file://localhost/C:/Music/a%20b.mp3` → `C:\Music\a b.mp3`; `file://localhost/Users/x/a.mp3` → `/Users/x/a.mp3` */
export function locationToPath(location: string): string {
  let s = location.trim().replace(/^file:\/\/localhost\//i, '').replace(/^file:\/\/\//i, '').replace(/^file:\/\//i, '');
  try { s = decodeURIComponent(s); } catch { /* a stray % — keep the raw text */ }
  if (/^[a-zA-Z]:[\\/]/.test(s)) return s.replace(/\//g, '\\');
  return s.startsWith('/') ? s : `/${s}`;
}

/**
 * A POSITION_MARK's colour: rekordbox writes a hot cue's colour as Red / Green / Blue (0-255 each) [0.40.0]. All three
 * whole numbers in range → '#rrggbb'; a mark without them (a memory cue, an older rekordbox) or with one missing → null.
 */
function markColour(el: Element): string | null {
  const parts = ['Red', 'Green', 'Blue'].map((a) => el.getAttribute(a));
  if (parts.some((p) => p == null || p.trim() === '')) return null;
  const v = parts.map((p) => Number(p));
  if (v.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) return null;
  return '#' + v.map((x) => x.toString(16).padStart(2, '0')).join('');
}

/** Parse a rekordbox collection XML; throws with a plain reason when the file is something else. */
export function parseRekordboxXml(text: string): RbCollection {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('the file is not valid XML');
  const root = doc.documentElement;
  if (!root || root.nodeName !== 'DJ_PLAYLISTS') throw new Error(`not a rekordbox collection (the file starts with <${root?.nodeName ?? '?'}>, not <DJ_PLAYLISTS>)`);
  const product = root.getElementsByTagName('PRODUCT')[0];
  const collection = root.getElementsByTagName('COLLECTION')[0];
  if (!collection) throw new Error('the rekordbox XML has no COLLECTION');
  const tracks: RbTrack[] = [];
  for (const el of Array.from(collection.children)) {
    if (el.nodeName !== 'TRACK') continue;
    const location = el.getAttribute('Location') ?? '';
    const tempos: RbTempo[] = [];
    const marks: RbMark[] = [];
    for (const child of Array.from(el.children)) {
      if (child.nodeName === 'TEMPO') {
        const bpm = num(child.getAttribute('Bpm'));
        if (bpm > 0) tempos.push({ inizio: num(child.getAttribute('Inizio')), bpm, metro: child.getAttribute('Metro') ?? '4/4', battito: Math.max(1, Math.round(num(child.getAttribute('Battito'), 1))) });
      } else if (child.nodeName === 'POSITION_MARK') {
        const end = child.getAttribute('End');
        marks.push({ name: child.getAttribute('Name') ?? '', type: num(child.getAttribute('Type')), start: num(child.getAttribute('Start')), end: end != null && end !== '' ? num(end) : null, num: Math.round(num(child.getAttribute('Num'), -1)), color: markColour(child) });
      }
    }
    tempos.sort((a, b) => a.inizio - b.inizio);
    marks.sort((a, b) => a.start - b.start);
    tracks.push({
      id: el.getAttribute('TrackID') ?? '',
      name: el.getAttribute('Name') ?? '',
      artist: el.getAttribute('Artist') ?? '',
      album: el.getAttribute('Album') ?? '',
      totalTime: num(el.getAttribute('TotalTime')),
      bpm: num(el.getAttribute('AverageBpm')),
      location,
      path: location ? locationToPath(location) : '',
      tonality: el.getAttribute('Tonality') ?? '',
      tempos,
      marks,
    });
  }
  return { product: product?.getAttribute('Name') ?? 'rekordbox', version: product?.getAttribute('Version') ?? '', tracks };
}

/**
 * rekordbox's beat grid as a StruKture tempo map: one range per tempo change, each anchored on
 * the bar's beat 1 (Inizio minus the beats before it in the bar). Null when there is no grid.
 */
export function rekordboxTempoMap(tempos: RbTempo[], dur: number): TempoRange[] | null {
  const valid = tempos.filter((t) => t.bpm >= 30 && t.bpm <= 300 && Number.isFinite(t.inizio));
  if (!valid.length || !(dur > 0)) return null;
  const ranges: TempoRange[] = [];
  for (const t of valid) {
    const anchor = t.inizio - (t.battito - 1) * (60 / t.bpm);
    const start = ranges.length ? t.inizio : 0;
    const prev = ranges[ranges.length - 1];
    // rekordbox can repeat a marker at the same tempo: one range covers them
    if (prev && Math.abs(prev.bpm - t.bpm) < 1e-6) continue;
    if (prev && start - prev.start < 0.01) { ranges[ranges.length - 1] = { start: prev.start, bpm: t.bpm, anchor }; continue; }
    if (start >= dur) break;
    ranges.push({ start, bpm: t.bpm, anchor });
    if (ranges.length >= 512) break;
  }
  return ranges.length ? ranges : null;
}

export const rbCueLabel = (m: RbMark): string => (m.num >= 0 ? (m.type === 4 ? 'HOT LOOP ' : 'HOT CUE ') + String.fromCharCode(65 + m.num) : m.type === 4 ? 'MEMORY LOOP' : 'MEMORY CUE');
