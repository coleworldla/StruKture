import { secondsToBeat } from './tempoMap';
/**
 * Canvas renderers ported from the prototype: DPR-aware sizing, curve plots,
 * beat grid, cue flags, TIMELINE lanes, overview map and the rekordbox-style
 * WAVEFORM.
 */
import { uiZoom } from '@/shell/uiScale';
import { E, songDataFor } from './state';
import { FPS } from './analysis';
import { deptColorOf } from './cueTypes';
import { fmt } from '@/time/smpte';
import { useSettings } from '@/settings/settings';
import { bandRgb, paintRegions, rgbCss, SECTIONS_SCHEME, solidRgb, wavePaint, type WavePaint } from './wavePaint';
import { now, useTransport } from './clock';
import { drawTempoMarkers, TEMPO_STRIP_H, WF_SECTION_H } from './tempoMarkerDrawing';
import { timelineWaveformEnvelope } from './timelineWaveform';

export interface Lane { name: string; kind: 'audio' | 'curve' | 'events' | 'lyrics'; color: string }

/** Timeline lanes, in order. */
export const LANES: Lane[] = [
  { name: 'WAVEFORM', kind: 'audio', color: '#3d4250' },
  { name: 'LYRICS', kind: 'lyrics', color: '#e8a94e' },
  { name: 'LOW', kind: 'curve', color: '#ff5c33' },
  { name: 'MID', kind: 'curve', color: '#ffc94d' },
  { name: 'HIGH', kind: 'curve', color: '#7dd8ff' },
  { name: 'BASS', kind: 'curve', color: '#ff8a3d' },
  { name: 'ENERGY', kind: 'curve', color: '#ff4d8f' },
  { name: 'VOCAL', kind: 'curve', color: '#e8a94e' },
  { name: 'BRIGHTNESS', kind: 'curve', color: '#b48cff' },
  { name: 'DENSITY', kind: 'curve', color: '#6ee7b7' },
  { name: 'KICK', kind: 'events', color: '#ff5c33' },
  { name: 'SNARE', kind: 'events', color: '#ffc94d' },
  { name: 'HAT', kind: 'events', color: '#7dd8ff' },
];

export const LANE_H = 44;
export const LANE_H_COLLAPSED = 22;
export const TIMELINE_CUE_H = 20;
export const TIMELINE_RULER_H = 22;
export const TIMELINE_HEADER_H = TEMPO_STRIP_H + TIMELINE_CUE_H + TIMELINE_RULER_H;
export const TIMELINE_MAX_LANE_H = 240;

export interface TimelineDrawOptions {
  viewStart?: number;
  viewDuration?: number;
  heights?: Record<string, number>;
  focus?: 'all' | 'lyrics';
}

export function timelineLanes(focus: 'all' | 'lyrics' = 'all'): Lane[] {
  return focus === 'lyrics' ? LANES.filter((lane) => ['WAVEFORM', 'LYRICS', 'VOCAL'].includes(lane.name)) : LANES;
}

export interface Ctx { x: CanvasRenderingContext2D; w: number; h: number }

/**
 * Size a canvas to its CSS box (or a fixed height) at ≤2× DPR and return a
 * cleared context. Unlike the prototype, the CSS height is pinned when `h` is
 * given so HiDPI displays do not stretch fixed-height canvases.
 */
export function cv(c: HTMLCanvasElement | null, h?: number): Ctx | null {
  if (!c) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const cr = c.getBoundingClientRect();
  const w = cr.width;
  const hh = h ? h * uiZoom() : cr.height;
  if (!w || !hh) return null;
  if (h && c.style.height !== `${h}px`) c.style.height = `${h}px`;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hh * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(hh * dpr); }
  const x = c.getContext('2d');
  if (!x) return null;
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.clearRect(0, 0, w, hh);
  return { x, w, h: hh };
}

export function plotCurve(x: CanvasRenderingContext2D, arr: ArrayLike<number>, X0: number, Y0: number, W: number, H: number, color: string, fill = true): void {
  x.beginPath();
  const n = arr.length;
  for (let px = 0; px <= W; px++) {
    const v = arr[Math.min(n - 1, Math.round((px / W) * (n - 1)))];
    const y = Y0 + H - 2 - v * (H - 6);
    if (px === 0) x.moveTo(X0 + px, y); else x.lineTo(X0 + px, y);
  }
  x.strokeStyle = color;
  x.lineWidth = 1.4;
  x.stroke();
  if (fill) {
    x.lineTo(X0 + W, Y0 + H);
    x.lineTo(X0, Y0 + H);
    x.closePath();
    x.fillStyle = color + '22';
    x.fill();
  }
}

export function grid(x: CanvasRenderingContext2D, w: number, h: number): void {
  const A = E.A;
  if (!A) return;
  x.strokeStyle = '#ffffff08';
  for (const t of A.beats) { const px = (t / A.dur) * w; x.beginPath(); x.moveTo(px, 0); x.lineTo(px, h); x.stroke(); }
  x.strokeStyle = '#ffffff14';
  for (const t of A.downbeats) { const px = (t / A.dur) * w; x.beginPath(); x.moveTo(px, 0); x.lineTo(px, h); x.stroke(); }
}

export function drawCueFlags(x: CanvasRenderingContext2D, w: number, h: number, vs?: number, vd?: number, compact?: boolean): void {
  const cs = E.cues;
  if (!cs.length || !E.A) return;
  const t0 = vs ?? 0;
  const d = vd ?? E.A.dur;
  x.font = 'bold 8px "Red Hat Mono",monospace';
  let last = -1e9;
  for (const c of cs) {
    const cx = ((c.t - t0) / d) * w;
    if (cx < -1 || cx > w + 1) continue;
    // the source's own colour (rekordbox / REAPER) first [0.40.0] — inline: draw.ts must not import cues.ts (a cycle)
    const col = c.color ?? deptColorOf(c.dept);
    const sel = E.cueSel === c.id;
    x.fillStyle = col;
    x.globalAlpha = sel ? 0.9 : 0.55;
    x.fillRect(cx - 0.5, 0, sel ? 2 : 1, h);
    x.globalAlpha = 1;
    if (compact) { x.fillRect(cx - 1, 0, 3, 7); continue; }
    const label = (c.name || '').slice(0, 22);
    const tw = x.measureText(label).width + 8;
    E.cueLabelW[c.id] = tw;
    if (cx < last + 4) { x.fillRect(cx - 1, 0, 3, 9); continue; }
    x.fillStyle = col;
    x.beginPath(); x.moveTo(cx, 0); x.lineTo(cx + tw, 0); x.lineTo(cx + tw, 12); x.lineTo(cx + 6, 12); x.lineTo(cx, 16); x.closePath(); x.fill();
    if (sel) { x.strokeStyle = '#fff'; x.lineWidth = 1; x.stroke(); }
    x.fillStyle = '#0b0c0f';
    x.fillText(label, cx + 4, 9);
    last = cx + tw;
  }
}

/** Which cue flag (if any) is under (px,py) in a ruler of width w. */
export function cueHitAt(px: number, py: number, w: number, vs?: number, vd?: number) {
  if (py < 0 || py > 16 || !E.A) return null;
  const t0 = vs ?? 0;
  const d = vd ?? E.A.dur;
  let best = null as typeof E.cues[number] | null;
  let bd = 9;
  for (const c of E.cues) {
    const cx = ((c.t - t0) / d) * w;
    if (cx < -2 || cx > w + 2) continue;
    const lw = E.cueLabelW[c.id] || 40;
    if (px >= cx - 4 && px <= cx + lw + 6) {
      const dd = Math.abs(px - cx);
      if (dd < bd + lw) { best = c; bd = dd; }
    }
  }
  return best;
}

function emptyNote(x: CanvasRenderingContext2D, w: number, h: number, msg: string) {
  x.fillStyle = '#575d6d';
  x.font = '9.5px "Red Hat Mono",monospace';
  x.textAlign = 'center';
  x.fillText(msg, w / 2, h / 2 + 3);
  x.textAlign = 'left';
}

export function timelineLaneMinHeight(lane: Lane): number {
  return lane.kind === 'lyrics' ? 80 : lane.kind === 'audio' ? 40 : 28;
}

export function laneH(lane: Lane, hidden: Record<string, boolean>, heights: Record<string, number> = {}): number {
  if (hidden[lane.name]) return LANE_H_COLLAPSED;
  const custom = heights[lane.name];
  const defaultH = lane.kind === 'lyrics' ? 104 : lane.kind === 'audio' ? 64 : lane.kind === 'events' ? 36 : LANE_H;
  return Number.isFinite(custom)
    ? Math.max(timelineLaneMinHeight(lane), Math.min(TIMELINE_MAX_LANE_H, custom)) : defaultH;
}

export function timelineHeight(hidden: Record<string, boolean>, options: TimelineDrawOptions = {}): number {
  return TIMELINE_HEADER_H + timelineLanes(options.focus).reduce((a, l) => a + laneH(l, hidden, options.heights), 0);
}

/** Keep every timeline layer in the same finite, in-song view. */
function timelineRange(options: TimelineDrawOptions): { start: number; duration: number } {
  const total = Math.max(0.001, E.A?.dur ?? 60);
  const duration = Number.isFinite(options.viewDuration) && options.viewDuration! > 0
    ? Math.min(total, Math.max(0.001, options.viewDuration!)) : total;
  const start = Number.isFinite(options.viewStart) ? Math.max(0, Math.min(total - duration, options.viewStart!)) : 0;
  return { start, duration };
}

/** Hide subpixel beats; retain a sparse bar grid at overview scale. */
function drawTimelineGrid(x: CanvasRenderingContext2D, w: number, h: number, start: number, duration: number): void {
  const A = E.A!;
  const end = start + duration;
  const groups: [number[], string, number][] = [[A.beats, '#ffffff08', 10], [A.downbeats, '#ffffff18', 28]];
  for (const [times, color, minGap] of groups) {
    x.strokeStyle = color;
    x.lineWidth = 1;
    let last = -Infinity;
    for (const time of times) {
      if (time < start || time > end) continue;
      const px = ((time - start) / duration) * w;
      if (px - last < minGap) continue;
      x.beginPath(); x.moveTo(px, 0); x.lineTo(px, h); x.stroke();
      last = px;
    }
  }
}

/** A seconds ruler independent of the beat map, with labels at readable intervals. */
function drawTimelineRuler(x: CanvasRenderingContext2D, w: number, start: number, duration: number): void {
  const top = TEMPO_STRIP_H + TIMELINE_CUE_H;
  x.fillStyle = '#11151d'; x.fillRect(0, top, w, TIMELINE_RULER_H);
  x.font = '10px "Red Hat Mono",monospace';
  const ideal = duration * 76 / Math.max(1, w);
  const magnitude = 10 ** Math.floor(Math.log10(ideal));
  const step = [1, 2, 5, 10].find((n) => n * magnitude >= ideal)! * magnitude;
  const decimals = step < 1 ? Math.min(3, Math.ceil(-Math.log10(step))) : 0;
  for (let tick = Math.ceil(start / step); tick * step < start + duration; tick++) {
    const seconds = tick * step;
    const px = ((seconds - start) / duration) * w;
    x.fillStyle = '#454d60'; x.fillRect(px, top + TIMELINE_RULER_H - 5, 1, 5);
    const mins = Math.floor(seconds / 60);
    const label = `${mins}:${(seconds % 60).toFixed(decimals).padStart(decimals ? decimals + 3 : 2, '0')}`;
    if (px + 5 + x.measureText(label).width <= w) {
      x.fillStyle = '#9aa5ba'; x.fillText(label, px + 5, top + 13);
    }
  }
}

export function drawTimeline(canvas: HTMLCanvasElement | null, hidden: Record<string, boolean>, options: TimelineDrawOptions = {}): void {
  const H = timelineHeight(hidden, options);
  const g = cv(canvas, H);
  if (!g) return;
  const { x } = g;
  const scale = uiZoom();
  const w = g.w / scale;
  // Timeline lane headers use layout pixels, so its canvas and pointer hits must too.
  x.save(); x.scale(scale, scale);
  const A = E.A;
  if (!A) { emptyNote(x, w, H, 'add a song from SET LIST to analyse it'); x.restore(); return; }
  const { start, duration } = timelineRange(options);
  x.save(); x.beginPath(); x.rect(0, TIMELINE_HEADER_H, w, H - TIMELINE_HEADER_H); x.clip();
  x.save(); x.translate(0, TIMELINE_HEADER_H); drawTimelineGrid(x, w, H - TIMELINE_HEADER_H, start, duration); x.restore();
  let y = TIMELINE_HEADER_H;
  timelineLanes(options.focus).forEach((ln) => {
    const LH = laneH(ln, hidden, options.heights);
    const y0 = y;
    y += LH;
    x.strokeStyle = '#14161c';
    x.beginPath(); x.moveTo(0, y0 + LH - 0.5); x.lineTo(w, y0 + LH - 0.5); x.stroke();
    if (hidden[ln.name]) { x.fillStyle = '#0e0f13'; x.fillRect(0, y0, w, LH - 1); return; }
    x.save(); x.beginPath(); x.rect(0, y0, w, LH - 1); x.clip();
    drawLane(x, w, ln, y0, LH, start, duration);
    x.restore();
  });
  x.restore();
  drawTempoMarkers(x, A.tempoMap ?? [{ start: 0, bpm: A.bpm }], w, H, start, duration);
  x.fillStyle = '#11131a'; x.fillRect(0, TEMPO_STRIP_H, w, TIMELINE_CUE_H);
  x.save(); x.translate(0, TEMPO_STRIP_H); drawCueFlags(x, w, H - TEMPO_STRIP_H, start, duration); x.restore();
  drawTimelineRuler(x, w, start, duration);
  x.restore();
}

export function drawLane(x: CanvasRenderingContext2D, w: number, ln: Lane, y: number, LH: number, viewStart = 0, viewDuration = E.A?.dur ?? 60): void {
  const A = E.A!;
  if (ln.name === 'WAVEFORM') {
    const mid = y + LH / 2;
    const amp = Math.max(1, LH / 2 - 6);
    const buffer = E.songId ? songDataFor(E.songId).buffer : null;
    const density = Math.min(2, window.devicePixelRatio || 1) * uiZoom();
    const envelope = timelineWaveformEnvelope(A.wpk, A.dur, buffer, viewStart, viewDuration, w * density);
    const columns = envelope.min.length;
    const step = w / columns;
    // A joined, antialiased silhouette remains clear at fractional pixel positions
    // during follow; actual sample extrema reveal transients hidden by overview bins.
    const trace = (p: CanvasPath) => {
      for (let column = 0; column < columns; column++) {
        const px = column * step, py = mid - envelope.max[column] * amp;
        if (column === 0) p.moveTo(px, py); else p.lineTo(px, py);
      }
      p.lineTo(w, mid - envelope.max[columns - 1] * amp);
      p.lineTo(w, mid - envelope.min[columns - 1] * amp);
      for (let column = columns - 1; column >= 0; column--) p.lineTo(column * step, mid - envelope.min[column] * amp);
      p.closePath();
    };
    // the silhouette is traced once a frame and filled once a stretch (a Path2D; traced again per stretch without one)
    const path = typeof Path2D === 'function' ? new Path2D() : null;
    if (path) trace(path);
    // Settings › LOOK › Waveform colour scheme [0.62.1]: one colour, or under SECTIONS one stretch per section, clipped to it
    const paint = currentWavePaint();
    const regions = paintRegions(paint, viewStart, viewStart + viewDuration);
    if (!regions.length) { const rgb = solidRgb(paint, viewStart); regions.push({ from: viewStart, to: viewStart, rgb, edge: rgb }); }
    const clipEach = regions.length > 1;
    // where two stretches meet, on a whole device pixel: an antialiased clip edge between pixels would leave both
    // stretches partly covering that column, a faint seam through the waveform
    const m = clipEach && typeof x.getTransform === 'function' ? x.getTransform() : null;
    const scale = m && m.a > 0 ? m.a : 1, shift = m && m.a > 0 ? m.e : 0;
    const joinX = (t: number) => (Math.round((((t - viewStart) / viewDuration) * w) * scale + shift) - shift) / scale;
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (clipEach) {
        const x0 = i === 0 ? ((r.from - viewStart) / viewDuration) * w : joinX(r.from);
        const x1 = i === regions.length - 1 ? ((r.to - viewStart) / viewDuration) * w : joinX(r.to);
        x.save(); x.beginPath(); x.rect(x0, y, x1 - x0, LH); x.clip();
      }
      x.fillStyle = rgbCss(r.rgb, 0.85);
      x.strokeStyle = rgbCss(r.edge, 0.9); x.lineWidth = 0.75;
      if (path) { x.fill(path); x.stroke(path); } else { x.beginPath(); trace(x); x.fill(); x.stroke(); }
      if (clipEach) x.restore();
    }
    x.strokeStyle = '#ffffff14'; x.lineWidth = 0.5;
    x.beginPath(); x.moveTo(0, mid); x.lineTo(w, mid); x.stroke();
  } else if (ln.kind === 'curve') {
    const key = ln.name.toLowerCase() as keyof typeof A.C;
    const values = A.C[key];
    x.beginPath();
    for (let px = 0; px <= w; px++) {
      const time = viewStart + (px / w) * viewDuration;
      const value = values[Math.min(values.length - 1, Math.max(0, Math.round((time / A.dur) * (values.length - 1))))] || 0;
      const py = y + LH - 4 - value * (LH - 10);
      if (px === 0) x.moveTo(px, py); else x.lineTo(px, py);
    }
    x.strokeStyle = ln.color; x.lineWidth = 1.4; x.stroke();
    x.lineTo(w, y + LH); x.lineTo(0, y + LH); x.closePath();
    x.fillStyle = ln.color + '22'; x.fill();
  } else if (ln.kind === 'lyrics') {
    drawLyricsLane(x, w, y, LH, ln.color, viewStart, viewDuration);
  } else {
    for (const ev of A.events[ln.name as 'KICK' | 'SNARE' | 'HAT']) {
      if (ev.t < viewStart || ev.t > viewStart + viewDuration) continue;
      const px = ((ev.t - viewStart) / viewDuration) * w;
      const h2 = 4 + ev.intensity * (LH - 12);
      x.fillStyle = ln.color;
      x.globalAlpha = 0.4 + ev.intensity * 0.6;
      x.fillRect(px - 1.2, y + LH - 5 - h2, 2.4, h2);
    }
    x.globalAlpha = 1;
  }
}

/** Transport overview map (36px). */
export function drawMini(canvas: HTMLCanvasElement | null): void {
  const g = cv(canvas, 36);
  if (!g) return;
  const { x, w } = g;
  const A = E.A;
  if (!A) { x.fillStyle = '#1c1f27'; x.fillRect(0, 18, w, 1); return; }
  for (const s of A.sections) {
    x.fillStyle = s.color + '26';
    x.fillRect((s.start / A.dur) * w, 0, ((s.end - s.start) / A.dur) * w, 36);
    x.fillStyle = s.color;
    x.fillRect((s.start / A.dur) * w, 0, 1.5, 36);
  }
  const paint = currentWavePaint();
  const mid = 18;
  let colour = '';
  for (let px = 0; px < w; px++) {
    const v = A.wpk[Math.min(A.wpk.length - 1, Math.round((px / w) * (A.wpk.length - 1)))];
    const css = rgbCss(solidRgb(paint, (px / w) * A.dur));
    if (css !== colour) { x.fillStyle = css; colour = css; }
    x.fillRect(px, mid - v * 14, 1, Math.max(1, v * 28));
  }
  const { loopA: la, loopB: lb, loopOn } = useTransport.getState();
  const lc = loopOn ? '#ff4d8f' : '#8a90a0';
  if (la != null && lb != null && lb > la) { const x0 = (la / A.dur) * w; const x1 = (lb / A.dur) * w; x.fillStyle = lc + '22'; x.fillRect(x0, 0, x1 - x0, 36); }
  if (la != null) { const x0 = (la / A.dur) * w; x.fillStyle = lc; x.fillRect(x0, 0, 2, 36); x.fillRect(x0, 0, 7, 2); x.fillRect(x0, 34, 7, 2); }
  if (lb != null) { const x1 = (lb / A.dur) * w; x.fillStyle = lc; x.fillRect(x1 - 2, 0, 2, 36); x.fillRect(x1 - 7, 0, 7, 2); x.fillRect(x1 - 7, 34, 7, 2); }
  drawCueFlags(x, w, 36, 0, A.dur, true);
}

let paintMemo: { key: string; paint: WavePaint } | null = null;
/**
 * The paint every song waveform draws with (Settings › LOOK › Waveform colour scheme) [0.62.1], made again only when the
 * scheme changes or, under SECTIONS, a section moves or is recoloured — so KEYFRAMES' cached strip redraws only then.
 */
export function currentWavePaint(): WavePaint {
  const name = useSettings.getState().set.scheme;
  const secs = name === SECTIONS_SCHEME ? (E.A?.sections ?? []) : [];
  const key = name === SECTIONS_SCHEME ? `${name}|${secs.map((s) => `${s.start},${s.color}`).join(';')}` : name;
  if (paintMemo?.key !== key) paintMemo = { key, paint: wavePaint(name, secs) };
  return paintMemo.paint;
}

/** Zoomable rekordbox-style waveform. Records the visible window in E.wfVS/E.wfVD. */
export function drawWf(canvas: HTMLCanvasElement | null, buffer: AudioBuffer | null, zoom: number, showSections = true): void {
  const g = cv(canvas);
  if (!g) return;
  const { x, w, h } = g;
  const A = E.A;
  if (!A || !buffer) { E.wfVS = 0; E.wfVD = A?.dur ?? 60; emptyNote(x, w, h, 'no song loaded'); return; }
  const dur = A.dur;
  const viewDur = dur / zoom;
  let c0 = Math.max(viewDur / 2, Math.min(dur - viewDur / 2, E.wfCenter || 0));
  if (zoom <= 1) c0 = dur / 2;
  const vs = c0 - viewDur / 2;
  const ve = c0 + viewDur / 2;
  E.wfVS = vs;
  E.wfVD = viewDur;
  const BAND = showSections ? WF_SECTION_H : 0;  // the editable DOM strip can replace this band
  const FOOT = 16;            // zoom / range readout at the bottom
  const top = BAND + TEMPO_STRIP_H;
  const bottom = h - FOOT;
  const mid = (top + bottom) / 2;
  const amp = Math.max(4, (bottom - top) / 2 - 3);
  // beat grid + waveform stay inside their own band: a loud master must never paint over the labels
  x.save();
  x.beginPath(); x.rect(0, top, w, Math.max(0, bottom - top)); x.clip();
  if (secondsToBeat(A, ve) - secondsToBeat(A, vs) < w / 4) {
    for (const t2 of A.beats) {
      if (t2 < vs || t2 > ve) continue;
      const px2 = ((t2 - vs) / viewDur) * w;
      const db = A.downbeats.includes(t2);
      x.strokeStyle = db ? '#ffffff1e' : '#ffffff0a';
      x.lineWidth = db ? 1 : 0.6;
      x.beginPath(); x.moveTo(px2, top); x.lineTo(px2, bottom); x.stroke();
    }
  }
  for (const s of A.sections) {
    const x0 = ((s.start - vs) / viewDur) * w;
    if (x0 >= 0 && x0 <= w) { x.fillStyle = s.color + '88'; x.fillRect(x0, top, 1, bottom - top); }
  }
  const d = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const spp = (viewDur * sr) / w;
  const stride = Math.max(1, Math.floor(spp / 220));
  const C = A.C;
  const cLen = C.energy.length;
  const paint = currentWavePaint();
  for (let px2 = 0; px2 < w; px2++) {
    const tt = vs + (px2 / w) * viewDur;
    const s0 = Math.floor(tt * sr);
    const s1 = Math.min(d.length, Math.ceil(s0 + spp) + 1);
    if (s0 >= d.length || s1 <= 0) continue;
    let mn = 1e9;
    let mx2 = -1e9;
    let sq = 0;
    let cnt = 0;
    for (let j = Math.max(0, s0); j < s1; j += stride) { const v = d[j]; if (v < mn) mn = v; if (v > mx2) mx2 = v; sq += v * v; cnt++; }
    if (mx2 < mn) continue;
    mn = Math.max(-1, mn); mx2 = Math.min(1, mx2);
    const rms = Math.min(1 / 1.6, Math.sqrt(sq / Math.max(1, cnt)));   // the RMS core never exceeds the peak envelope
    const fi = Math.max(0, Math.min(cLen - 1, Math.round(tt * FPS)));
    const lo = C.low[fi] + C.bass[fi] * 0.5;
    const md = C.mid[fi];
    const hi = C.high[fi];
    const rgb = bandRgb(paint, tt, lo, md, hi);
    x.fillStyle = rgbCss(rgb, 0.62);
    x.fillRect(px2, mid + mn * amp, 1, Math.max(1, (mx2 - mn) * amp));
    x.fillStyle = rgbCss(rgb);
    x.fillRect(px2, mid - rms * amp * 1.6, 1, Math.max(1, rms * amp * 3.2));
  }
  x.restore();
  if (showSections) {
    // section strip on top of everything: a dark band, the section colour underneath, readable name chips kept inside the canvas
    x.fillStyle = '#0d1018';
    x.fillRect(0, 0, w, BAND);
    x.font = 'bold 9px "Red Hat Mono",monospace';
    let lastChip = -1e9;
    for (const s of A.sections) {
      const x0 = ((s.start - vs) / viewDur) * w;
      const x1 = ((s.end - vs) / viewDur) * w;
      if (x1 < 0 || x0 > w) continue;
      const a0 = Math.max(0, x0);
      const a1 = Math.min(w, x1);
      x.fillStyle = s.color + '33';
      x.fillRect(a0, 0, a1 - a0, BAND);
      x.fillStyle = s.color;
      x.fillRect(a0, BAND - 2, a1 - a0, 2);
      const tw = x.measureText(s.name).width;
      let cx = Math.max(2, x0 + 3);
      if (cx + tw + 8 > w) cx = Math.max(2, w - tw - 8);                 // a label at the right edge slides back into view
      if (cx < lastChip + 4 || tw + 8 > a1 - a0 + 40) continue;          // no overlapping chips, none for slivers
      x.fillStyle = '#0b0c0fd8'; x.fillRect(cx, 1, tw + 8, BAND - 3);
      x.fillStyle = s.color; x.fillText(s.name, cx + 4, 10);
      lastChip = cx + tw + 8;
    }
  }
  x.fillStyle = '#0d1018cc';
  x.fillRect(0, bottom, w, FOOT);
  x.fillStyle = '#575d6d';
  x.font = '9px "Red Hat Mono",monospace';
  x.fillText(`×${zoom.toFixed(1)} · ${viewDur.toFixed(2)}s view · ${fmt(vs)}–${fmt(ve)}`, 8, h - 5);
  x.save(); x.translate(0, BAND); drawTempoMarkers(x, A.tempoMap ?? [{ start: 0, bpm: A.bpm }], w, bottom - BAND, vs, viewDur); x.restore();
  x.save(); x.translate(0, top); drawCueFlags(x, w, bottom - top, vs, viewDur); x.restore();
}

/** Playhead x inside the waveform view, or null when out of view. */
export function wfPlayheadFrac(): number | null {
  const vs = E.wfVS;
  const vd = E.wfVD || (E.A?.dur ?? 60);
  const f = (now() - vs) / vd;
  return f < 0 || f > 1 ? null : f;
}

/** Crop labels at their natural font size instead of horizontally compressing them. */
function lyricLabel(x: CanvasRenderingContext2D, text: string, width: number): string {
  if (x.measureText(text).width <= width) return text;
  const suffix = '…';
  let low = 0; let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (x.measureText(text.slice(0, mid) + suffix).width <= width) low = mid; else high = mid - 1;
  }
  return low ? text.slice(0, low).trimEnd() + suffix : '';
}

/** TIMELINE › LYRICS: readable phrase cards above a separate row of timed words. */
export function drawLyricsLane(x: CanvasRenderingContext2D, w: number, y: number, LH: number, color: string, viewStart = 0, viewDuration = E.A?.dur ?? 60): void {
  const l = E.songId ? songDataFor(E.songId).lyrics : undefined;
  x.save(); x.beginPath(); x.rect(0, y, w, LH); x.clip();
  if (!l || !l.lines.length) {
    x.fillStyle = '#98a1b3'; x.font = '12px Manrope,sans-serif';
    x.fillText('Add words in LYRICS — transcribe the vocal stem or paste your lyrics.', 10, y + LH / 2 + 4);
    x.restore();
    return;
  }
  const end = viewStart + viewDuration;
  const wordsH = Math.max(20, Math.min(44, Math.round(LH * 0.29)));
  const phraseH = Math.max(24, LH - wordsH - 30);
  const wordsY = y + phraseH + 9;
  let visibleLines = 0;
  let labelledWords = 0;
  let visibleWords = 0;
  x.fillStyle = color + '06'; x.fillRect(0, y, w, LH);
  x.font = '12px Manrope,sans-serif';
  x.textBaseline = 'middle';
  for (const ln of l.lines) {
    if (ln.e <= viewStart || ln.s >= end) continue;
    visibleLines++;
    const lx = Math.max(0, ((ln.s - viewStart) / viewDuration) * w);
    const rx = Math.min(w, ((ln.e - viewStart) / viewDuration) * w);
    const cardW = Math.max(0, rx - lx - 2);
    x.fillStyle = color + '18'; x.fillRect(lx, y + 5, cardW, phraseH);
    x.fillStyle = color + '99'; x.fillRect(lx, y + 5, Math.min(2, cardW), phraseH);
    if (cardW >= 32) {
      x.save(); x.beginPath(); x.rect(lx + 5, y + 5, cardW - 10, phraseH); x.clip();
      x.fillStyle = '#f0e7d8';
      let remainder = ln.text.trim();
      const rows = Math.max(1, Math.floor((phraseH - 8) / 17));
      for (let row = 0; row < rows && remainder; row++) {
        const cropped = lyricLabel(x, remainder, cardW - 12);
        if (row === rows - 1 || cropped === remainder) {
          x.fillText(cropped, lx + 6, y + 17 + row * 17); break;
        }
        // Wrap at a word boundary when one fits; long single words stay cropped.
        const raw = cropped.replace(/…$/, '');
        const split = raw.lastIndexOf(' ');
        const line = split > 0 ? raw.slice(0, split) : cropped;
        x.fillText(line, lx + 6, y + 17 + row * 17);
        if (split <= 0) break;
        remainder = remainder.slice(split).trimStart();
      }
      x.restore();
    }
    for (const wd of ln.words) {
      if (wd.e <= viewStart || wd.s >= end) continue;
      visibleWords++;
      const x0 = Math.max(0, ((wd.s - viewStart) / viewDuration) * w);
      const x1 = Math.min(w, Math.max(x0 + 1, ((wd.e - viewStart) / viewDuration) * w));
      const chipW = Math.max(1, x1 - x0 - 1);
      x.fillStyle = color + (wd.p != null && wd.p < 0.5 ? '22' : '44');
      x.fillRect(x0, wordsY, chipW, wordsH);
      const tw = x.measureText(wd.w).width;
      if (chipW - 8 >= tw) {
        labelledWords++;
        x.fillStyle = '#f0f1f5'; x.fillText(wd.w, x0 + 4, wordsY + wordsH / 2);
      }
    }
  }
  x.fillStyle = '#98a1b3'; x.font = '10px Manrope,sans-serif';
  if (!visibleLines) x.fillText('No lyrics in this range — pan to a vocal phrase.', 10, y + LH / 2);
  else if (visibleWords && labelledWords < visibleWords / 2) x.fillText('Zoom in to read timed words · full line in the reader', 10, y + LH - 8);
  else x.fillText('PHRASES / TIMED WORDS', 10, y + LH - 8);
  x.restore();
}
