/**
 * The music under KEYFRAMES' lanes — the waveform, the KICK / SNARE / HAT hits and the cues, drawn on the lanes'
 * own beat axis. Every seconds-based source goes through the tempo map first (secondsToBeat, or beatToSeconds for
 * a column's time span) and then the view's beat → x, so a tempo marker that moves the grid moves the music with
 * it and a hit sits on the line it was played on.
 *
 * The waveform is the slow part, so it is drawn once into an offscreen canvas and blitted until something it was
 * drawn from changes — the analysis, its tempo map (every applyTempoMap replaces the array, undo included), the
 * samples or peaks, the view, the pixel ratio, the strip's height. A key drag changes none of them, so a drag frame
 * never recomputes a peak. Where there is no offscreen 2D context (jsdom) it is drawn straight into the panel's
 * context every frame. Ticks and cue flags are cheap and drawn live from beats worked out once per analysis and map.
 *
 * Reads nothing from the store: the caller hands in the analysis, the samples and the cues, so this module stays
 * outside the import cycle and holds no module-level read of it.
 */
import type { Analysis, EventKind } from './analysis';
import type { Cue } from './state';
import type { TempoRange } from './tempoMap';
import { beatToSeconds, secondsToBeat } from './tempoMap';
import { sampleRangeExtrema } from './tempoViewport';
import { deptColorOf } from './cueTypes';
import { skinRev } from '@/theme/skin';
import { DEFAULT_SCHEME, rgbCss, solidRgb, wavePaint, type WavePaint } from './wavePaint';

/** The strip's height in css px when WAVEFORM or HITS is on. */
export const KF_MUSIC_STRIP_H = 28;

/** The KEYFRAMES view the music is drawn into: its width in css px, the beat at x = 0, the zoom, the pixel ratio. */
export interface KfMusicView { w: number; fromBeat: number; pxPerBeat: number; dpr: number }
/** The VIEW ▾ rows — each drawn only when it is on. */
export interface KfMusicLayers { waveform: boolean; hits: boolean; cues: boolean }
/** What the music is drawn from. `samples` is the decoded buffer's channel 0, null once the buffer was evicted —
 * the analysis peaks (`A.wpk`) stand in then. */
export interface KfMusicSource {
  A: Analysis; samples: Float32Array | null; sampleRate: number; cues: readonly Cue[];
  /** The song waveforms' colours (draw.ts currentWavePaint) [0.62.1]; Rekordbox Classic when left out. */
  paint?: WavePaint;
}

type Hit = { b: number; i: number };
type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

const KINDS: readonly EventKind[] = ['KICK', 'SNARE', 'HAT'];
const KIND_COLOR: Record<EventKind, string> = { KICK: '#ff5c33', SNARE: '#ffc94d', HAT: '#7dd8ff' };
const LINE_COLOR: Partial<Record<EventKind, string>> = { KICK: '#ff5c3322', SNARE: '#ffc94d22' };
const STRIP_BG = '#0e1016';
const SEPARATOR = '#ffffff14';
/** The waveform's opacity over the strip [0.62.1: 0.85, from 0.45 in grey] — its colour is the paint's. */
const WAVE_ALPHA = 0.85;
let defaultPaint: WavePaint | null = null;
const paintOf = (src: KfMusicSource): WavePaint => src.paint ?? (defaultPaint ??= wavePaint(DEFAULT_SCHEME, []));
/** Past this many samples in view the buffer costs more than it shows — the 1600 analysis peaks draw it instead
 * (the BPM editor's threshold). */
const DETAIL_SAMPLES = 2_000_000;
/** A KICK or SNARE line closer than this to the last one drawn of its kind is left out. */
const LINE_GAP_PX = 6;
/** A cue flag carries its name only with this much room before the next flag. */
const CUE_NAME_PX = 40;
const CUE_FONT = '700 8px "Red Hat Mono",monospace';
/** Red Hat Mono at 8 px, per character — enough to cut a name short without measureText. */
const CUE_CHAR_PX = 5;

export function kfMusicStripH(layers: KfMusicLayers): number {
  return layers.waveform || layers.hits ? KF_MUSIC_STRIP_H : 0;
}

// ---------- hit beats ----------

type HitCache = { map: TempoRange[] | undefined; events: Analysis['events'] | undefined; beatDur: number; out: Record<EventKind, Hit[]> };
const hitCache = new WeakMap<Analysis, HitCache>();

/** Each kind's hits in song beats, sorted — worked out once per analysis and tempo map, and again only when the
 * map is replaced (applyTempoMap, undo) or the events are. */
export function eventBeats(A: Analysis): Record<EventKind, Hit[]> {
  const hit = hitCache.get(A);
  if (hit && hit.map === A.tempoMap && hit.events === A.events && hit.beatDur === A.beatDur) return hit.out;
  const out = { KICK: [], SNARE: [], HAT: [] } as Record<EventKind, Hit[]>;
  for (const kind of KINDS) {
    const list: Hit[] = [];
    for (const e of A.events?.[kind] ?? []) {
      const b = secondsToBeat(A, e.t);
      if (Number.isFinite(b)) list.push({ b, i: Number.isFinite(e.intensity) ? e.intensity : 0 });
    }
    list.sort((p, q) => p.b - q.b);
    out[kind] = list;
  }
  hitCache.set(A, { map: A.tempoMap, events: A.events, beatDur: A.beatDur, out });
  return out;
}

/** The first index whose beat is at or after `b`. */
function firstAtOrAfter(list: readonly Hit[], b: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid].b < b) lo = mid + 1; else hi = mid; }
  return lo;
}

/** The hits of the given kinds from `fromBeat` to `toBeat` (both ends in), kind by kind in the order asked, each
 * sorted — found by binary search, so a long song costs nothing outside the view. */
export function hitsInView(A: Analysis, fromBeat: number, toBeat: number, kinds: readonly EventKind[]): { kind: EventKind; b: number; i: number }[] {
  const out: { kind: EventKind; b: number; i: number }[] = [];
  if (!(toBeat >= fromBeat)) return out;
  const all = eventBeats(A);
  for (const kind of kinds) {
    const list = all[kind] ?? [];
    for (let j = firstAtOrAfter(list, fromBeat); j < list.length && list[j].b <= toBeat; j++) out.push({ kind, b: list[j].b, i: list[j].i });
  }
  return out;
}

// ---------- view ----------

function viewOk(v: KfMusicView): boolean {
  return Number.isFinite(v.w) && v.w > 0 && Number.isFinite(v.pxPerBeat) && v.pxPerBeat > 0 && Number.isFinite(v.fromBeat);
}
const b2x = (v: KfMusicView, b: number) => (b - v.fromBeat) * v.pxPerBeat;
const x2b = (v: KfMusicView, px: number) => v.fromBeat + px / v.pxPerBeat;
const clamp01 = (v: number) => (v > 0 ? (v < 1 ? v : 1) : 0);

/** The cues in beats, sorted, with their colour (the source's, else the department's) — a cue sheet is short, so this is per frame. */
function cueMarks(A: Analysis, cues: readonly Cue[]): { b: number; name: string; color: string }[] {
  const out: { b: number; name: string; color: string }[] = [];
  for (const c of cues) {
    if (!Number.isFinite(c.t)) continue;
    const b = secondsToBeat(A, c.t);
    if (Number.isFinite(b)) out.push({ b, name: c.name ?? '', color: c.color ?? deptColorOf(c.dept) });
  }
  return out.sort((p, q) => p.b - q.b);
}

// ---------- waveform ----------

type WaveSource = { kind: 'samples'; data: Float32Array; rate: number } | { kind: 'wpk'; data: Float32Array };

/** The buffer while the view holds at most 2M of its samples, else (or once the buffer was evicted) the peaks. */
function waveSource(view: KfMusicView, src: KfMusicSource): WaveSource | null {
  const A = src.A;
  if (!(A.dur > 0)) return null;
  const s = src.samples;
  if (s && s.length && src.sampleRate > 0) {
    const t0 = Math.max(0, beatToSeconds(A, view.fromBeat)), t1 = Math.min(A.dur, beatToSeconds(A, x2b(view, view.w)));
    if (Math.max(0, t1 - t0) * src.sampleRate <= DETAIL_SAMPLES) return { kind: 'samples', data: s, rate: src.sampleRate };
  }
  return A.wpk?.length ? { kind: 'wpk', data: A.wpk } : null;
}

/** A stride-8 max-abs over the whole buffer — the basis analysis.peaks normalises `wpk` by, so a column read from
 * the buffer and one read from the peaks are the same size and nothing jumps when the buffer is evicted. */
const peakCache = new WeakMap<Float32Array, number>();
function stridePeak(s: Float32Array): number {
  let p = peakCache.get(s);
  if (p === undefined) {
    p = 0;
    for (let j = 0, n = s.length; j < n; j += 8) { const v = Math.abs(s[j]); if (v > p) p = v; }
    peakCache.set(s, p);
  }
  return p || 1;
}

/** One column's [min, max] over audio seconds [t0, t1), scaled to −1 … 1. The peaks are one-sided, so they draw
 * symmetric. */
function columnExtrema(wave: WaveSource, t0: number, t1: number, dur: number): [number, number] {
  const d = wave.data;
  if (wave.kind === 'samples') {
    const from = Math.floor(t0 * wave.rate), to = Math.max(from + 1, Math.ceil(t1 * wave.rate));
    const [mn, mx] = sampleRangeExtrema(d, from, to), peak = stridePeak(d);
    return [-clamp01(-mn / peak), clamp01(mx / peak)];
  }
  const n = d.length;
  const i0 = Math.min(n - 1, Math.max(0, Math.floor(t0 / dur * n)));
  const i1 = Math.min(n, Math.max(i0 + 1, Math.ceil(t1 / dur * n)));
  let m = 0;
  for (let i = i0; i < i1; i++) { const v = d[i]; if (v > m) m = v; }
  m = clamp01(m);
  return [-m, m];
}

/** The waveform as filled paths of 1 px bars, a column per css px, centred in [y0, y0 + h): one path per colour
 * run — one in all for a named scheme, one per section under SECTIONS [0.62.1]. */
function drawWave(c: Ctx2D, y0: number, h: number, view: KfMusicView, A: Analysis, wave: WaveSource, paint: WavePaint): void {
  const cols = Math.ceil(view.w);
  const mid = y0 + h / 2, amp = Math.max(1, h / 2 - 1);
  c.globalAlpha = WAVE_ALPHA;
  let colour = '';
  let t0 = beatToSeconds(A, view.fromBeat);
  for (let col = 0; col < cols; col++) {
    const t1 = beatToSeconds(A, x2b(view, col + 1));
    if (t1 > 0 && t0 < A.dur && t1 > t0) {
      const css = rgbCss(solidRgb(paint, Math.max(0, t0)));
      if (css !== colour) {
        if (colour) c.fill();
        c.fillStyle = css; colour = css;
        c.beginPath();
      }
      const [mn, mx] = columnExtrema(wave, Math.max(0, t0), Math.min(A.dur, t1), A.dur);
      const top = mid - mx * amp, bottom = mid - mn * amp;
      c.rect(col, top, 1, Math.max(1, bottom - top));
    }
    t0 = t1;
  }
  if (colour) c.fill();
  c.globalAlpha = 1;
}

/** Object identities as numbers, so the cache key holds no reference — an evicted buffer is not kept alive by it. */
const objectIds = new WeakMap<object, number>();
let nextObjectId = 1;
function idOf(o: object | null | undefined): number {
  if (!o) return 0;
  let id = objectIds.get(o);
  if (!id) { id = nextObjectId++; objectIds.set(o, id); }
  return id;
}

/** The one offscreen canvas (there is one KEYFRAMES canvas), made on first use. `offscreenFailed` remembers an
 * environment without an offscreen 2D context, which then draws straight into the panel's context from then on. */
let offscreen: { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } | null = null;
let offscreenFailed = false;
let waveKey: number[] | null = null;

function offscreenCtx(pw: number, ph: number): { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } | null {
  if (offscreenFailed) return null;
  try {
    if (!offscreen) {
      if (typeof OffscreenCanvas !== 'function') { offscreenFailed = true; return null; }
      const canvas = new OffscreenCanvas(pw, ph);
      const ctx = canvas.getContext('2d');
      if (!ctx) { offscreenFailed = true; return null; }
      offscreen = { canvas, ctx };
    }
    if (offscreen.canvas.width !== pw) offscreen.canvas.width = pw;
    if (offscreen.canvas.height !== ph) offscreen.canvas.height = ph;
    return offscreen;
  } catch {
    offscreenFailed = true; offscreen = null; waveKey = null;
    return null;
  }
}

function sameKey(a: readonly number[] | null, b: readonly number[]): boolean {
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The waveform into [top, top + h): blitted from the cache while nothing it was drawn from changed. */
function drawWaveCached(x: CanvasRenderingContext2D, top: number, h: number, view: KfMusicView, src: KfMusicSource): void {
  const A = src.A, wave = waveSource(view, src);
  if (!wave) return;
  const dpr = Number.isFinite(view.dpr) && view.dpr > 0 ? Math.min(4, view.dpr) : 1;
  const pw = Math.max(1, Math.ceil(view.w * dpr)), ph = Math.max(1, Math.ceil(h * dpr));
  const off = offscreenCtx(pw, ph);
  const paint = paintOf(src);
  if (!off) { drawWave(x, top, h, view, A, wave, paint); return; }
  const key = [idOf(A), idOf(A.tempoMap), A.totalBeats, A.beatDur, A.dur, idOf(wave.data), wave.kind === 'samples' ? wave.rate : -1,
    view.fromBeat, view.pxPerBeat, view.w, dpr, h, skinRev(), idOf(paint)];
  if (!sameKey(waveKey, key)) {
    waveKey = null;                                                    // a throw half-way leaves no stale key behind
    off.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    off.ctx.clearRect(0, 0, view.w, h);
    drawWave(off.ctx, 0, h, view, A, wave, paint);
    waveKey = key;
  }
  x.drawImage(off.canvas, 0, top, pw / dpr, ph / dpr);
}

// ---------- strip ----------

/** The music strip between the ruler band and the lanes: the waveform, K / S / H ticks rising from its floor
 * (height by intensity, one tick per px per kind — the strongest), cue flags, and a 1 px separator. Never throws:
 * a drawing failure leaves the strip's background and the lanes as they are. */
export function drawKfMusicStrip(x: CanvasRenderingContext2D, top: number, h: number, view: KfMusicView, src: KfMusicSource, layers: KfMusicLayers): void {
  if (!(h > 0) || !viewOk(view)) return;
  try {
    x.save();
    x.fillStyle = STRIP_BG; x.fillRect(0, top, view.w, h);
    const body = h - 1;                                                // the bottom row is the separator
    if (layers.waveform) drawWaveCached(x, top, body, view, src);
    const A = src.A, toBeat = x2b(view, view.w);
    if (layers.hits) {
      const all = eventBeats(A);
      x.globalAlpha = 0.9;
      for (const kind of ['HAT', 'SNARE', 'KICK'] as const) {        // KICK on top
        const list = all[kind];
        x.fillStyle = KIND_COLOR[kind];
        let col = NaN, best = 0;
        const flush = () => {
          if (col !== col) return;
          const th = Math.max(1, best * body * 0.45);
          x.fillRect(col, top + body - th, 1, th);
        };
        for (let j = firstAtOrAfter(list, view.fromBeat - 1 / view.pxPerBeat); j < list.length && list[j].b <= toBeat; j++) {
          const c = Math.floor(b2x(view, list[j].b)), i = clamp01(list[j].i);
          if (c === col) { if (i > best) best = i; continue; }
          flush(); col = c; best = i;
        }
        flush();
      }
      x.globalAlpha = 1;
    }
    if (layers.cues && src.cues.length) {
      const marks = cueMarks(A, src.cues);
      x.font = CUE_FONT;
      for (let k = 0; k < marks.length; k++) {
        const m = marks[k], px = Math.round(b2x(view, m.b));
        if (px < -2 || px > view.w + 2) continue;
        x.fillStyle = m.color;
        x.fillRect(px - 1, top, 2, body);                              // the 2 px flag and its pennant
        x.fillRect(px + 1, top, 4, 3);
        const room = (k + 1 < marks.length ? b2x(view, marks[k + 1].b) : Infinity) - px;
        if (!m.name || room < CUE_NAME_PX) continue;                   // too close to the next flag for a name
        const chars = Math.floor((room - 8) / CUE_CHAR_PX);
        x.fillText(m.name.length > chars ? `${m.name.slice(0, Math.max(1, chars - 1))}…` : m.name, px + 6, top + 10);
      }
    }
    x.fillStyle = SEPARATOR; x.fillRect(0, top + h - 1, view.w, 1);
  } catch {
    /* a drawing failure must never take the KEYFRAMES frame down with it */
  } finally {
    try { x.restore(); } catch { /* as above */ }
  }
}

/** Faint full-height lines behind the lanes, from y0 to y1 — drawn by the caller before the rows' curves: KICK and
 * SNARE when HITS is on (a line closer than 6 px to the last one of its kind is left out), cues in their department
 * colour when CUES is on. Never throws. */
export function drawKfMusicLines(x: CanvasRenderingContext2D, y0: number, y1: number, view: KfMusicView, src: KfMusicSource, layers: KfMusicLayers): void {
  if (!layers.hits && !layers.cues) return;
  if (!(y1 > y0) || !viewOk(view)) return;
  try {
    x.save();
    const A = src.A, toBeat = x2b(view, view.w), hh = y1 - y0;
    if (layers.hits) {
      const all = eventBeats(A);
      for (const kind of ['SNARE', 'KICK'] as const) {
        const list = all[kind];
        x.fillStyle = LINE_COLOR[kind]!;
        let last = -Infinity;
        for (let j = firstAtOrAfter(list, view.fromBeat); j < list.length && list[j].b <= toBeat; j++) {
          const px = Math.round(b2x(view, list[j].b));
          if (px - last < LINE_GAP_PX) continue;
          x.fillRect(px, y0, 1, hh);
          last = px;
        }
      }
    }
    if (layers.cues && src.cues.length) {
      for (const m of cueMarks(A, src.cues)) {
        const px = b2x(view, m.b);
        if (px < -1 || px > view.w + 1) continue;
        x.fillStyle = m.color + '33';
        x.fillRect(Math.round(px), y0, 1, hh);
      }
    }
  } catch {
    /* as the strip: never take the frame down */
  } finally {
    try { x.restore(); } catch { /* as above */ }
  }
}
