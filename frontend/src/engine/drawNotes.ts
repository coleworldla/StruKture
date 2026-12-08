import { secondsToBeat, beatToSeconds, songBarCounter, songBeatCounter, tempoGridLines } from './tempoMap';
/**
 * Signal Notes grid, Curve Lab preview and shape editor — ported from the
 * prototype's drawSigNotes / drawPreview / drawEditor.
 */
import { cv, grid, plotCurve } from './draw';
import { E, type KfPoint, type SigNote } from './state';
import { FPS } from './analysis';
import { cfg, processed, rawCurve, sampleShape, snCurveVal, type Blend } from './curves';
import { snGridDiv, snSnapOn, totalBeats } from './notes';
// the playhead — or a running FILLER's place in its loop [0.58.0]: its notes sound as it loops
import { engineNow as now } from './fillers';
import { usePrefs } from '@/persist/prefs';
import { drawEditorTempoMarkers, EDITOR_TEMPO_H } from './editorTempoMarkers';
import { clampEditorOffset, clampEditorZoom, editorZoomView } from './editorZoom';

/** One lane's row on the canvas: `top` in canvas px (scroll applied), `h` its height. */
export interface SnRow { lane: number; top: number; h: number }
export interface SnLayout {
  /** the visible lanes in order (one row when a lane is shown alone) */
  rows: SnRow[];
  /** height of all rows together */
  total: number;
  viewH: number;
  /** vertical scroll applied (0 unless the rows outgrow the view) */
  scroll: number;
  /** px of a weight-1 row */
  base: number;
  /** px a weight-1 row would need to fill the view exactly */
  fit: number;
  solo: number | null;
}
export interface SnGeom { w: number; h: number; GX: number; RY: number; /** px of a weight-1 row (see layout) */ laneH: number; gw: number; layout: SnLayout }

/** rows never get shorter than this; the ROWS + button stops here */
export const SN_MIN_ROW = 26;
export const SN_MAX_ROW = 260;

/** A lane's row weight: 1 unless the user dragged its lower edge (0.5–6). */
export function laneWeight(l: { h?: number } | undefined): number {
  const w = l?.h ?? 1;
  return Number.isFinite(w) ? Math.max(0.5, Math.min(6, w)) : 1;
}

/**
 * Pure: the rows for lanes of the given weights inside a view `viewH` px tall.
 * Rows fill the view when they fit; when they would drop under SN_MIN_ROW, or
 * the user asked for taller rows (`rowPx`), they overflow and `scroll` applies
 * (clamped). `solo` shows one lane alone, filling the view.
 */
export function layoutRows(weights: number[], viewH: number, opts: { solo?: number | null; rowPx?: number; scroll?: number } = {}): SnLayout {
  const solo = opts.solo != null && opts.solo >= 0 && opts.solo < weights.length ? opts.solo : null;
  const visible = solo != null ? [solo] : weights.map((_, i) => i);
  const sum = visible.reduce((s, i) => s + weights[i], 0) || 1;
  const view = Math.max(0, viewH);
  const fit = view / sum;
  const want = solo != null ? 0 : Math.min(SN_MAX_ROW, opts.rowPx || 0);
  const base = Math.max(SN_MIN_ROW, fit, want);
  const rows: SnRow[] = [];
  let y = 0;
  for (const i of visible) { const h = base * weights[i]; rows.push({ lane: i, top: y, h }); y += h; }
  const total = y;
  const scroll = Math.max(0, Math.min(Math.max(0, total - view), opts.scroll || 0));
  for (const r of rows) r.top -= scroll;
  return { rows, total, viewH: view, scroll, base, fit, solo };
}

/** The notes canvas, registered by the panel so the tick loop can place the playhead. */
let notesCanvas: HTMLCanvasElement | null = null;
export function setNotesCanvas(c: HTMLCanvasElement | null): void { notesCanvas = c; }
export function getNotesCanvas(): HTMLCanvasElement | null { return notesCanvas; }

export function snGeom(c: HTMLCanvasElement | null = notesCanvas): SnGeom | null {
  if (!c) return null;
  const cr = c.getBoundingClientRect();
  const w = cr.width;
  const h = cr.height;
  const GX = 110;
  const RY = 20 + (usePrefs.getState().editorVisibility.notes.tempo ? EDITOR_TEMPO_H : 0);
  const layout = layoutRows(E.lanes.map(laneWeight), h - RY, { solo: E.snSolo, rowPx: E.snRowPx, scroll: E.snScrollY });
  for (const r of layout.rows) r.top += RY;
  return { w, h, GX, RY, laneH: layout.base, gw: w - GX, layout };
}

/** The row a lane occupies (undefined while another lane is shown alone). */
export function snRow(lane: number, g: SnGeom): SnRow | undefined {
  return g.layout.rows.find((r) => r.lane === lane);
}

/** The lane under canvas y, clamped to the first / last visible row. */
export function snLaneAtY(py: number, g: SnGeom): number {
  const rows = g.layout.rows;
  if (!rows.length) return 0;
  for (const r of rows) if (py < r.top + r.h) return r.lane;
  return rows[rows.length - 1].lane;
}

/** rows by lane index for a geom; a geom without a layout (older tests) gets uniform rows */
function rowsByLane(g: Pick<SnGeom, 'RY' | 'laneH'> & { layout?: SnLayout }, laneCount: number): (SnRow | undefined)[] {
  const out: (SnRow | undefined)[] = new Array(laneCount);
  if (g.layout) { for (const r of g.layout.rows) out[r.lane] = r; return out; }
  for (let i = 0; i < laneCount; i++) out[i] = { lane: i, top: g.RY + i * g.laneH, h: g.laneH };
  return out;
}

/** Shared BPM drawing/hit viewport, using the notes editor's cumulative beat axis. */
export function snTempoGeom(g: SnGeom) {
  return { left: g.GX, width: g.gw, top: 0, height: g.h, fromBeat: E.snOff, toBeat: E.snOff + totalBeats() / E.snZoom };
}

export function b2x(b: number, g: SnGeom): number {
  return g.GX + ((b - E.snOff) / totalBeats()) * g.gw * E.snZoom;
}

export function x2b(x: number, g: SnGeom): number {
  const tb = totalBeats();
  return Math.max(0, Math.min(tb, E.snOff + ((x - g.GX) / (g.gw * E.snZoom)) * tb));
}

export function snClamp(): void {
  const beats = totalBeats();
  E.snZoom = clampEditorZoom(E.snZoom, beats);
  E.snOff = clampEditorOffset(E.snOff, beats, E.snZoom);
}

export function snSetZoom(z: number, anchorB?: number, anchorX?: number): void {
  const g = snGeom();
  const fraction = g && g.gw > 0 && anchorX != null ? (anchorX - g.GX) / g.gw : undefined;
  const view = editorZoomView(totalBeats(), E.snZoom, E.snOff, z, anchorB, fraction);
  E.snZoom = view.zoom; E.snOff = view.offset;
}

/** Playhead x for the notes canvas (song time → beats → px). */
export function notesPlayheadX(t: number): number | null {
  const g = snGeom();
  if (!g || !E.A) return null;
  return b2x(secondsToBeat(E.A, t), g);
}

/** Auto-scroll the notes view to keep the playhead visible while playing (prototype tick) — SIGNAL NOTES FOLLOW, a device pref. */
export function notesFollow(t: number): boolean {
  if (!usePrefs.getState().snFollow || E.snZoom <= 1 || !E.A) return false;
  const bt = secondsToBeat(E.A, t);
  const span = totalBeats() / E.snZoom;
  if (bt < E.snOff || bt > E.snOff + span) { E.snOff = bt - span * 0.1; snClamp(); return true; }
  return false;
}

export function drawSigNotes(canvas: HTMLCanvasElement | null, snSel: string | null): void {
  snClamp();
  const g = snGeom(canvas);
  if (!g) return;
  const c = cv(canvas);
  if (!c) return;
  const { x } = c;
  const { w, h, GX, RY } = g;
  const tb = totalBeats();
  const A = E.A;
  const visibility = usePrefs.getState().editorVisibility.notes;
  const rulerTop = visibility.tempo ? EDITOR_TEMPO_H : 0;
  x.fillStyle = '#0d1018';
  x.fillRect(0, 0, w, h);
  x.save();
  x.beginPath(); x.rect(GX, 0, w - GX, h); x.clip();
  // beat grid + ruler (visible range only)
  const vb0 = Math.max(0, Math.floor(E.snOff));
  const vb1 = Math.min(tb, Math.ceil(E.snOff + tb / E.snZoom));
  // Both the ruler and magnet subdivisions follow each tempo marker's beat anchor.
  const pxPerBeat = g.gw * E.snZoom / tb;
  const detailed = pxPerBeat >= 40;
  const sub = snSnapOn() && snGridDiv() < 1 ? snGridDiv() : 0;
  const division = sub && pxPerBeat * sub >= 5 ? sub : 1;
  const lines = A && visibility.grid ? tempoGridLines(A, vb0, vb1, division) : [];
  // the bars and the beats are counted over the whole song from its first downbeat (engine/tempoMap songBarCounter,
  // songBeatCounter) — a tempo marker's Beat-1 anchor re-phases the grid, it does not start the count again
  let barOf: ((beat: number) => number) | null = null;
  let lastBar = -1;                                                   // two downbeats a sliver apart share a number: label it once
  let beatOf: ((beat: number) => number) | null = null;
  for (const { beat, index, downbeat: bar } of lines) {
    const px = b2x(beat, g);
    const whole = Math.abs(index - Math.round(index)) < 1e-6;
    if (!whole) {
      x.strokeStyle = detailed ? '#ffffff12' : '#ffffff06'; x.lineWidth = detailed ? 0.75 : 0.5;
      x.beginPath(); x.moveTo(px, RY + 6); x.lineTo(px, h); x.stroke();
      continue;
    }
    x.strokeStyle = bar ? detailed ? '#ffffff30' : '#ffffff1c' : detailed ? '#ffffff1c' : '#ffffff08';
    x.lineWidth = bar ? 1 : detailed ? 0.85 : 0.6;
    x.beginPath(); x.moveTo(px, RY); x.lineTo(px, h); x.stroke();
    if (bar && A) {
      // every other bar (every bar when zoomed in) is labelled with the song-wide count of its first beat — the grid's
      // beat lines up to it, not 4 · (bar − 1) + 1, which after a partial bar matched no beat. Without anchors: 1, 9, 17 …
      const n = (barOf ??= songBarCounter(A))(beat);
      const again = n === lastBar; lastBar = n;
      if (n >= 1 && ((n - 1) % 2 === 0 || E.snZoom >= 3) && !again) { x.fillStyle = '#8a90a0'; x.font = '9px "Red Hat Mono",monospace'; x.fillText(String((beatOf ??= songBeatCounter(A))(beat)), px + 3, rulerTop + 13); }
    }
    if (E.snZoom >= 6 && !bar) { x.fillStyle = '#575d6d'; x.font = '8px "Red Hat Mono",monospace'; x.fillText('·' + (((index % 4 + 4) % 4) + 1), px + 3, rulerTop + 13); }
  }
  // markers from sections
  if (A && visibility.sections) {
    let lastChip = -1e9;
    for (const s of A.sections) {
      const px = b2x(secondsToBeat(A, s.start), g);
      x.strokeStyle = s.color + 'aa';
      x.lineWidth = 1.3;
      x.beginPath(); x.moveTo(px, rulerTop); x.lineTo(px, h); x.stroke();
      x.font = 'bold 8.5px "Red Hat Mono",monospace';
      const tw = x.measureText(s.name).width;
      if (px + 3 >= GX && px + 3 + tw + 8 <= w - 2 && px + 3 > lastChip + 6) {
        x.fillStyle = '#0b0c0fd8'; x.fillRect(px + 3, rulerTop + 2, tw + 8, 14);
        x.fillStyle = s.color; x.fillText(s.name, px + 7, rulerTop + 12);
        lastChip = px + 3 + tw + 8;
      }
    }
  }
  if (A && visibility.tempo) drawEditorTempoMarkers(x, A, snTempoGeom(g));
  x.restore();
  if (visibility.tempo) {
    x.fillStyle = '#102019'; x.fillRect(0, 0, GX, EDITOR_TEMPO_H);
    x.fillStyle = '#6ee7b7'; x.font = 'bold 8px "Red Hat Mono",monospace'; x.fillText('BPM MARKERS', 8, 14);
  }
  // lanes: the rows of the layout (a lane shown alone, rows taller than the panel scroll)
  const L = g.layout;
  const counts = new Array<number>(E.lanes.length).fill(0);
  for (const nn of E.notes) if (nn.lane >= 0 && nn.lane < counts.length) counts[nn.lane]++;
  x.save();
  x.beginPath(); x.rect(0, RY, w, h - RY); x.clip();
  for (const r of L.rows) {
    if (r.top + r.h <= RY || r.top >= h) continue;
    const i = r.lane;
    x.fillStyle = i % 2 ? '#ffffff05' : '#ffffff02';
    x.fillRect(GX, r.top, w - GX, r.h);
    x.strokeStyle = '#ffffff10';
    x.beginPath(); x.moveTo(0, r.top + 0.5); x.lineTo(w, r.top + 0.5); x.stroke();
    x.fillStyle = '#0e0f13';
    x.fillRect(0, r.top, GX, r.h);
    x.strokeStyle = '#1c1f27';
    x.beginPath(); x.moveTo(GX - 0.5, r.top); x.lineTo(GX - 0.5, r.top + r.h); x.stroke();
    if (r.h >= 34) {
      x.fillStyle = '#575d6d';
      x.font = '8px "Red Hat Mono",monospace';
      x.fillText(`${counts[i]} notes · signal.${i}`, 10, r.top + r.h / 2 + 12);
    }
  }
  x.restore();
  // notes — only the rows on screen, only the beats in view; slivers are one rectangle,
  // curves get fewer points the narrower the note (2,000 notes at FIT must stay cheap)
  x.save();
  x.beginPath(); x.rect(GX, RY, w - GX, h - RY); x.clip();
  const rowOf = rowsByLane(g, E.lanes.length);
  for (const nn of E.notes) {
    const lane = E.lanes[nn.lane];
    const r = rowOf[nn.lane];
    if (!lane || !r || r.top + r.h <= RY || r.top >= h) continue;
    const x0 = b2x(nn.start, g);
    const x1 = b2x(nn.start + nn.dur, g);
    const nw = Math.max(12, x1 - x0);
    if (x0 + nw < GX || x0 > w) continue;
    const pad = r.h >= 40 ? 6 : 3;
    const y = r.top + pad;
    const nh = r.h - pad * 2;
    const multi = E.snMulti.has(nn.id);
    const sel = nn.id === snSel || multi;
    const col = lane.color;
    const act = E.active.has(nn.id);
    if (nw < 18 && !sel && !act) {
      x.globalAlpha = 0.8; x.fillStyle = col; x.fillRect(x0, y, nw, nh); x.globalAlpha = 1;
      continue;
    }
    if (act) { x.shadowColor = col; x.shadowBlur = 18; }
    x.globalAlpha = act ? 1 : sel ? 0.95 : 0.8;
    x.fillStyle = col;
    x.beginPath(); x.roundRect(x0, y, nw, nh, 5); x.fill();
    x.globalAlpha = 1;
    x.strokeStyle = act ? '#ffffff' : multi ? '#ffffff' : sel ? '#ffffffcc' : '#ffffff55';
    x.lineWidth = act ? 2.4 : multi ? 2.2 : sel ? 2 : 1.2;
    x.beginPath(); x.roundRect(x0, y, nw, nh, 5); x.stroke();
    if (multi) { x.setLineDash([3, 2]); x.strokeStyle = '#0b0c0f'; x.lineWidth = 1; x.beginPath(); x.roundRect(x0 + 1.5, y + 1.5, nw - 3, nh - 3, 4); x.stroke(); x.setLineDash([]); }
    x.shadowBlur = 0;
    if (nw > 26 && nh >= 14) {
      const segs = Math.max(4, Math.min(16, Math.round(nw / 8)));
      x.beginPath();
      for (let i2 = 0; i2 <= segs; i2++) {
        const t = i2 / segs;
        const cy = y + 4 + (1 - snCurveVal(nn.curve, t, nn)) * (nh - 8);
        const cx = x0 + 6 + t * (nw - 12);
        if (i2 === 0) x.moveTo(cx, cy); else x.lineTo(cx, cy);
      }
      x.strokeStyle = '#0b0c0fd0'; x.lineWidth = 3; x.stroke();
      x.strokeStyle = '#ffffffee'; x.lineWidth = 1.6; x.stroke();
    }
    if (nh >= 12) {
      x.fillStyle = '#0b0c0f80';
      x.fillRect(x0 + 3, y + 3, 4, nh - 6);
      x.fillRect(x0 + nw - 7, y + 3, 4, nh - 6);
    }
    if (nw > 64 && nh >= 20) {
      x.fillStyle = '#0b0c0fa8'; x.fillRect(x0 + 8, y + nh - 15, Math.min(nw - 16, 86), 12);
      x.fillStyle = '#fff'; x.font = 'bold 8px "Red Hat Mono",monospace';
      x.fillText(`${nn.curve} ${Math.round(nn.velocity * 100)}`, x0 + 12, y + nh - 6);
    }
  }
  // marquee (shift-drag)
  const mq = E.snMarquee;
  if (mq) {
    const mx = Math.min(mq.x0, mq.x1);
    const my = Math.min(mq.y0, mq.y1);
    const mw = Math.abs(mq.x1 - mq.x0);
    const mh = Math.abs(mq.y1 - mq.y0);
    x.fillStyle = '#ff4d8f22'; x.fillRect(mx, my, mw, mh);
    x.setLineDash([4, 3]); x.strokeStyle = '#ff4d8f'; x.lineWidth = 1; x.strokeRect(mx + 0.5, my + 0.5, mw, mh); x.setLineDash([]);
  }
  x.restore();
  if (E.snZoom > 1) {
    const f0 = E.snOff / tb;
    const f1 = (E.snOff + tb / E.snZoom) / tb;
    x.fillStyle = '#ffffff10'; x.fillRect(GX, h - 6, w - GX, 6);
    x.fillStyle = '#ff4d8f'; x.fillRect(GX + f0 * (w - GX), h - 6, Math.max(8, (f1 - f0) * (w - GX)), 6);
  }
  // vertical scrollbar once the rows outgrow the panel (the wheel over the notes or the lane names; the thumb drags)
  if (L.total > L.viewH + 0.5) {
    const trackH = Math.max(1, h - RY);
    const thumbH = Math.max(14, trackH * (L.viewH / L.total));
    const thumbY = RY + (L.scroll / Math.max(1, L.total - L.viewH)) * (trackH - thumbH);
    x.fillStyle = '#ffffff12'; x.fillRect(w - 10, RY, 10, trackH);
    x.fillStyle = '#9aa0b0'; x.beginPath(); x.roundRect(w - 8, thumbY + 1, 6, Math.max(4, thumbH - 2), 3); x.fill();
  }
}

/** Ids of the notes whose rectangles intersect a canvas-px rectangle (marquee). */
export function notesInRect(x0: number, y0: number, x1: number, y1: number, g: Pick<SnGeom, 'RY' | 'laneH' | 'GX' | 'gw' | 'w'> & { layout?: SnLayout }, notes: SigNote[] = E.notes): string[] {
  const rx0 = Math.min(x0, x1);
  const rx1 = Math.max(x0, x1);
  const ry0 = Math.min(y0, y1);
  const ry1 = Math.max(y0, y1);
  const rowOf = rowsByLane(g, E.lanes.length);
  const out: string[] = [];
  for (const nn of notes) {
    const r = rowOf[nn.lane];
    if (!r) continue;
    const nx0 = b2x(nn.start, g as SnGeom);
    const nx1 = Math.max(nx0 + 12, b2x(nn.start + nn.dur, g as SnGeom));
    const pad = r.h >= 40 ? 6 : 3;
    const ny0 = r.top + pad;
    const ny1 = r.top + r.h - pad;
    if (nx1 >= rx0 && nx0 <= rx1 && ny1 >= ry0 && ny0 <= ry1) out.push(nn.id);
  }
  return out;
}

export interface SnHit { nn: SigNote; zone: 'left' | 'right' | 'body' }

export function snHit(px: number, py: number, canvas: HTMLCanvasElement | null = notesCanvas): SnHit | null {
  const g = snGeom(canvas);
  if (!g || py < g.RY || px < g.GX) return null;
  const rowOf = rowsByLane(g, E.lanes.length);
  for (let i = E.notes.length - 1; i >= 0; i--) {
    const nn = E.notes[i];
    const r = rowOf[nn.lane];
    if (!r) continue;
    const pad = r.h >= 40 ? 6 : 3;
    const y = r.top + pad;
    const nh = r.h - pad * 2;
    if (py < y - 4 || py > y + nh + 4) continue;
    const x0 = b2x(nn.start, g);
    const x1 = Math.max(x0 + 12, b2x(nn.start + nn.dur, g));
    if (px >= x0 - 6 && px <= x1 + 6) {
      const zone = px < x0 + 10 ? 'left' : px > x1 - 10 ? 'right' : 'body';
      return { nn, zone };
    }
  }
  return null;
}

// ---------- Curve Lab ----------

export function editorPts(selLane: string, sel: SigNote | undefined): KfPoint[] {
  if (selLane === 'NOTE') {
    if (sel) {
      if (sel.kf && sel.kf.length > 1) return sel.kf;
      return [[0, Math.round(snCurveVal(sel.curve, 0) * 100) / 100, 'smooth'], [1, Math.round(snCurveVal(sel.curve, 1) * 100) / 100]];
    }
    return [[0, 0], [1, 0]];
  }
  const c = cfg(selLane);
  return c.behavior === 'Manual Envelope' ? c.manual : c.shape;
}

export function drawPreview(canvas: HTMLCanvasElement | null, selLane: string, sel: SigNote | undefined, blend: Blend): void {
  const g = cv(canvas);
  if (!g) return;
  const { x, w, h } = g;
  const A = E.A;
  if (!A) { x.fillStyle = '#575d6d'; x.font = '11px Manrope,sans-serif'; x.fillText('Load a song to preview lane curves', 10, h / 2); return; }
  grid(x, w, h);
  for (const s of A.sections) { x.fillStyle = s.color; x.globalAlpha = 0.5; x.fillRect((s.start / A.dur) * w, 0, 1, h); x.globalAlpha = 1; }
  if (selLane === 'NOTE') {
    if (!sel) { x.fillStyle = '#575d6d'; x.font = '11px Manrope,sans-serif'; x.fillText('Click a signal note to inspect it', 10, h / 2); return; }
    const nF = A.C.energy.length;
    const out = new Float32Array(nF);
    for (const nn of E.notes) {
      if (nn.lane !== sel.lane) continue;
      const s0 = beatToSeconds(A, nn.start);
      const s1 = beatToSeconds(A, nn.start + nn.dur);
      for (let i = Math.max(0, Math.round(s0 * FPS)); i < Math.min(nF, Math.round(s1 * FPS)); i++) {
        const v = snCurveVal(nn.curve, (i / FPS - s0) / Math.max(0.001, s1 - s0), nn) * nn.velocity;
        if (v > out[i]) out[i] = v;
      }
    }
    const xs0 = ((beatToSeconds(A, sel.start)) / A.dur) * w;
    const xs1 = ((beatToSeconds(A, sel.start + sel.dur)) / A.dur) * w;
    x.fillStyle = '#ffffff10';
    x.fillRect(xs0, 0, Math.max(2, xs1 - xs0), h);
    plotCurve(x, out, 0, 0, w, h, E.lanes[sel.lane]?.color ?? '#ff4d8f');
    x.fillStyle = '#575d6d'; x.font = '9px "Red Hat Mono",monospace';
    x.fillText(`signal.${sel.lane} · ${sel.label} · highlighted span = this note`, 8, 13);
    return;
  }
  const raw = rawCurve(selLane);
  if (raw) plotCurve(x, raw, 0, 0, w, h, '#3a3f4d', false);
  else for (const ev of A.events[selLane as 'KICK' | 'SNARE' | 'HAT'] || []) { const px = (ev.t / A.dur) * w; x.fillStyle = '#3a3f4d'; x.fillRect(px - 1, h - 8 - ev.intensity * 20, 2, ev.intensity * 20 + 8); }
  plotCurve(x, processed(selLane, blend, selLane), 0, 0, w, h, '#ff4d8f');
  x.fillStyle = '#575d6d'; x.font = '9px "Red Hat Mono",monospace'; x.fillText('RAW', 8, 13);
  x.fillStyle = '#ff4d8f'; x.fillText('OUTPUT', 36, 13);
}

export const ED_PAD = 16;

export function drawEditor(canvas: HTMLCanvasElement | null, selLane: string, sel: SigNote | undefined): void {
  const g = cv(canvas);
  if (!g) return;
  const { x, w, h } = g;
  const P = ED_PAD;
  x.strokeStyle = '#1c1f27';
  for (let i = 0; i <= 4; i++) {
    const y = P + ((h - 2 * P) * i) / 4;
    x.beginPath(); x.moveTo(P, y); x.lineTo(w - P, y); x.stroke();
    const xx = P + ((w - 2 * P) * i) / 4;
    x.beginPath(); x.moveTo(xx, P); x.lineTo(xx, h - P); x.stroke();
  }
  const pts = editorPts(selLane, sel);
  const ac = '#ff4d8f';
  const snE = selLane === 'NOTE' ? sel : undefined;
  const usePreset = !!(snE && !(snE.kf && snE.kf.length > 1));
  x.beginPath();
  for (let px = 0; px <= w - 2 * P; px++) {
    const t = px / (w - 2 * P);
    const v = Math.max(0, Math.min(1, usePreset ? snCurveVal(snE!.curve, t) : sampleShape(pts, t)));
    const y = h - P - v * (h - 2 * P);
    if (px === 0) x.moveTo(P, y); else x.lineTo(P + px, y);
  }
  x.strokeStyle = ac; x.lineWidth = 2; x.stroke();
  x.lineTo(w - P, h - P); x.lineTo(P, h - P); x.closePath();
  x.fillStyle = ac + '1e'; x.fill();
  pts.forEach(([px, py], i) => {
    const cx = P + px * (w - 2 * P);
    const cy = h - P - py * (h - 2 * P);
    x.beginPath(); x.arc(cx, cy, i === E.dragIdx ? 7 : 5, 0, 7);
    x.fillStyle = i === E.dragIdx ? '#fff' : ac; x.fill();
    x.strokeStyle = '#0b0c0f'; x.lineWidth = 2; x.stroke();
  });
  x.fillStyle = '#575d6d'; x.font = '9px "Red Hat Mono",monospace';
  x.fillText('1.0', 3, P + 3);
  x.fillText('0.0', 3, h - P + 3);
}

/** Pointer position → editor coordinates 0–1 (prototype edPt). */
export function edPt(e: { clientX: number; clientY: number; currentTarget: Element }): { mx: number; my: number } {
  const r = e.currentTarget.getBoundingClientRect();
  const P = ED_PAD;
  return {
    mx: Math.max(0, Math.min(1, (e.clientX - r.left - P) / (r.width - 2 * P))),
    my: Math.max(0, Math.min(1, 1 - (e.clientY - r.top - P) / (r.height - 2 * P))),
  };
}

export function edHitIdx(pts: KfPoint[], mx: number, my: number, tol = 0.07): number {
  let bi = -1;
  let bd2 = tol;
  pts.forEach(([px, py], i) => { const d = Math.hypot(px - mx, (py - my) * 0.6); if (d < bd2) { bd2 = d; bi = i; } });
  return bi;
}

/**
 * Update the set of sounding notes; returns true when it changed (caller redraws).
 * One playhead → beat conversion per tick and a beat comparison per note (the
 * tempo map is monotonic, so this is the seconds test without 2 × n conversions).
 */
export function updateActiveNotes(): boolean {
  const A = E.A;
  if (!A) return false;
  const bt = secondsToBeat(A, now());
  const na = new Set<string>();
  let changed = false;
  for (const nn of E.notes) {
    if (bt >= nn.start && bt < nn.start + nn.dur) { na.add(nn.id); if (!E.active.has(nn.id)) changed = true; }
  }
  if (!changed && na.size === E.active.size) return false;
  E.active = na;
  return true;
}

/** Live value of a note at the playhead (info cards). */
export function noteLiveValue(nn: SigNote): { act: boolean; v: number } {
  const A = E.A;
  if (!A) return { act: false, v: 0 };
  const t = now();
  const s0 = beatToSeconds(A, nn.start);
  const s1 = beatToSeconds(A, nn.start + nn.dur);
  const act = t >= s0 && t < s1;
  const v = act ? snCurveVal(nn.curve, (t - s0) / Math.max(0.001, s1 - s0), nn) * nn.velocity : 0;
  return { act, v };
}
