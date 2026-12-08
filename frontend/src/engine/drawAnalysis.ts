/**
 * ANALYSIS panel renderer: log-frequency spectrum with peak-hold, band boxes
 * with threshold handles, and one envelope lane per band. Ported from the
 * prototype's drawAnalysis / anGeom / anHit.
 */
import { cv } from './draw';
import { E, type Band } from './state';
import { FPS } from './analysis';
import { activeSongData, anBin, anDb, anSpectrumAt, AN_DB, AN_FMAX, AN_FMIN, AN_N, buildSpectro } from './bands';
import { now } from './clock';

export interface AnGeom { w: number; h: number; specH: number; SX: number; axisH: number; laneY: number; laneH: number; LX: number; MW: number }

let analysisCanvas: HTMLCanvasElement | null = null;
export function setAnalysisCanvas(c: HTMLCanvasElement | null): void { analysisCanvas = c; }

export function anGeom(c: HTMLCanvasElement | null = analysisCanvas): AnGeom | null {
  if (!c) return null;
  const cr = c.getBoundingClientRect();
  const w = cr.width;
  const h = cr.height;
  const nb = Math.max(1, E.bands.length);
  // spectrum takes ~45%, but never starves the lanes below 26px each; lanes then fill the rest exactly
  let specH = Math.round(h * 0.45);
  const minLanes = nb * 26 + 6;
  if (h - specH < minLanes) specH = Math.max(70, h - minLanes);
  return { w, h, specH, SX: 44, axisH: 16, laneY: specH + 6, laneH: (h - specH - 6) / nb, LX: 58, MW: 26 };
}

export function fx(f: number, g: AnGeom): number { return g.SX + (Math.log(f / AN_FMIN) / Math.log(AN_FMAX / AN_FMIN)) * (g.w - g.SX - 8); }
export function xf(x: number, g: AnGeom): number { return AN_FMIN * Math.pow(AN_FMAX / AN_FMIN, (x - g.SX) / (g.w - g.SX - 8)); }
export function dbY(db: number, g: AnGeom): number { return (g.specH - g.axisH) * (1 - (db + AN_DB) / AN_DB) + 6; }
export function yDb(y: number, g: AnGeom): number { return Math.max(-AN_DB, Math.min(0, (1 - (y - 6) / (g.specH - g.axisH)) * AN_DB - AN_DB)); }

export function anLevel(bd: Band, t: number): number {
  if (!bd.curve) return -AN_DB;
  return bd.curve[Math.max(0, Math.min(bd.curve.length - 1, Math.round(t * FPS)))];
}

const NB = 140;
const peak = new Float32Array(NB);
const barS = new Float32Array(NB);
// filled on first draw, not at module load: bands.ts → tick.ts → routing.ts → this module is an import
// cycle, and reading AN_DB here while bands.ts is still evaluating threw at boot (0.17.36)
let metersReady = false;
function readyMeters(): void {
  if (metersReady) return;
  metersReady = true;
  peak.fill(-AN_DB);
  barS.fill(-AN_DB);
}

export function drawAnalysis(canvas: HTMLCanvasElement | null = analysisCanvas): void {
  readyMeters();
  const g = anGeom(canvas);
  const c = cv(canvas);
  if (!g || !c) return;
  const { x, w, h } = c;
  const ac = '#ff4d8f';
  const mono = '"Red Hat Mono",monospace';
  const d = activeSongData();
  const A = E.A;
  if (!d || !A || !d.buffer) {
    x.fillStyle = '#0b0c0f'; x.fillRect(0, 0, w, h);
    x.fillStyle = '#575d6d'; x.font = '9.5px ' + mono; x.textAlign = 'center';
    x.fillText('add a song from SET LIST to see its spectrum', w / 2, h / 2 + 3); x.textAlign = 'left';
    return;
  }
  if (!d.spec) buildSpectro();
  const t = now();
  const K = AN_N / 2;
  const sr = d.buffer.sampleRate;
  const fi = Math.max(0, Math.min((d.spec?.n || 1) - 1, Math.round(t * FPS)));
  const spec = d.spec ? d.spec.data.subarray(fi * K, (fi + 1) * K) : d.specBuilding ? null : anSpectrumAt(d.buffer, t);
  // spectrum: bars in log bins with peak-hold dashes
  x.fillStyle = '#0b0c0f'; x.fillRect(0, 0, w, g.specH);
  for (const f of [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) {
    const px = fx(f, g);
    x.strokeStyle = '#ffffff10'; x.beginPath(); x.moveTo(px, 4); x.lineTo(px, g.specH - g.axisH); x.stroke();
    x.fillStyle = '#575d6d'; x.font = '8.5px ' + mono; x.textAlign = 'center'; x.fillText(String(f), px, g.specH - 3);
  }
  x.textAlign = 'left';
  if (spec) {
    const bw = (w - g.SX - 8) / NB;
    for (let i = 0; i < NB; i++) {
      const f0 = xf(g.SX + i * bw, g);
      const f1 = xf(g.SX + (i + 1) * bw, g);
      const k0 = anBin(f0, sr);
      const k1 = Math.max(k0, anBin(f1, sr));
      let s = 0;
      for (let k = k0; k <= k1; k++) s += spec[k];
      const db = anDb((s / (k1 - k0 + 1)) * 4);
      barS[i] = db > barS[i] ? db : barS[i] * 0.75 + db * 0.25;
      peak[i] = db > peak[i] ? db : peak[i] - 0.35;
      const y = dbY(barS[i], g);
      const py = dbY(peak[i], g);
      const px = g.SX + i * bw;
      const sh = Math.round(56 + ((barS[i] + AN_DB) / AN_DB) * 70);
      x.fillStyle = `rgb(${sh},${sh},${sh + 4})`; x.fillRect(px, y, Math.max(1, bw - 1), g.specH - g.axisH - y);
      x.fillStyle = '#e8eaf0'; x.fillRect(px, py, Math.max(1, bw - 1), 1);
    }
  }
  // bands
  for (const bd of E.bands) {
    const sel = bd.id === E.anSel;
    const x0 = fx(bd.lo, g);
    const x1 = fx(bd.hi, g);
    const ty = dbY(bd.thr, g);
    x.fillStyle = bd.color + (sel ? '14' : '0a'); x.fillRect(x0, 4, x1 - x0, g.specH - g.axisH - 4);
    x.strokeStyle = sel ? bd.color : '#3a3f4d'; x.lineWidth = sel ? 1.2 : 1; x.strokeRect(x0 + 0.5, 4.5, x1 - x0 - 1, g.specH - g.axisH - 5);
    x.fillStyle = sel ? '#e8eaf0' : '#8a90a0'; x.font = 'bold 9.5px ' + mono; x.fillText(bd.name.toUpperCase(), x0 + 5, 16);
    x.fillStyle = '#8a90a0'; x.font = '8.5px ' + mono; x.fillText(`${Math.round(bd.lo)}–${Math.round(bd.hi)}`, x0 + 5, 27); x.fillText(`${Math.round(bd.thr)} DB`, x0 + 5, 38);
    x.strokeStyle = bd.color; x.lineWidth = 1; x.beginPath(); x.moveTo(x0, ty + 0.5); x.lineTo(x1, ty + 0.5); x.stroke();
    x.fillStyle = bd.color; x.fillRect(x1 - 4, ty - 3, 7, 7);
    const lv = anLevel(bd, t);
    x.fillStyle = bd.color; x.font = '8.5px ' + mono; x.fillText(String(Math.round(lv + AN_DB)), x1 + 6, ty + 3);
  }
  // lanes
  x.fillStyle = '#0e0f13'; x.fillRect(0, g.laneY - 4, w, h - g.laneY + 4);
  E.bands.forEach((bd, i) => {
    const y0 = g.laneY + i * g.laneH;
    const LH = g.laneH - 8;
    const lx = g.LX;
    const lw = w - lx - g.MW - 14;
    const sel = bd.id === E.anSel;
    x.strokeStyle = '#1c1f27'; x.beginPath(); x.moveTo(0, y0 - 4); x.lineTo(w, y0 - 4); x.stroke();
    x.fillStyle = sel ? bd.color : '#8a90a0'; x.font = (LH < 34 ? 'bold 8px ' : 'bold 9.5px ') + mono; x.fillText(bd.name.toUpperCase().slice(0, 7), 6, y0 + LH / 2 + 3);
    x.fillStyle = '#14161c'; x.fillRect(lx, y0, lw, LH);
    if (bd.curve) {
      const n = bd.curve.length;
      const thrY = y0 + LH * (1 - (bd.thr + AN_DB) / AN_DB);
      x.beginPath(); x.moveTo(lx, y0 + LH);
      for (let px = 0; px <= lw; px++) { const v = (bd.curve[Math.min(n - 1, Math.round((px / lw) * (n - 1)))] + AN_DB) / AN_DB; x.lineTo(lx + px, y0 + LH - v * LH); }
      x.lineTo(lx + lw, y0 + LH); x.closePath();
      x.fillStyle = '#262a35'; x.fill();
      x.save(); x.beginPath(); x.rect(lx, y0, lw, thrY - y0); x.clip(); x.fillStyle = bd.color; x.fill(); x.restore();
      x.setLineDash([3, 3]); x.strokeStyle = bd.color + 'aa'; x.beginPath(); x.moveTo(lx, thrY + 0.5); x.lineTo(lx + lw, thrY + 0.5); x.stroke(); x.setLineDash([]);
      x.fillStyle = bd.color + '88';
      for (const ht of bd.hits || []) { const px = lx + (ht / A.dur) * lw; x.fillRect(px, y0, 1.5, LH); }
      x.fillStyle = '#575d6d'; x.font = '8px ' + mono; x.fillText(String(Math.round(bd.thr + AN_DB)), lx + 2, y0 + 8);
      const lv = (anLevel(bd, t) + AN_DB) / AN_DB;
      const mx = w - g.MW - 6;
      x.fillStyle = '#0b0c0f'; x.fillRect(mx, y0, g.MW - 8, LH);
      x.strokeStyle = '#262a35'; x.strokeRect(mx + 0.5, y0 + 0.5, g.MW - 9, LH - 1);
      x.fillStyle = lv >= (bd.thr + AN_DB) / AN_DB ? bd.color : '#3a3f4d'; x.fillRect(mx + 2, y0 + LH - lv * (LH - 4) - 2, g.MW - 12, lv * (LH - 4));
      x.fillStyle = '#e8eaf0'; x.font = '9px ' + mono; x.textAlign = 'right'; x.fillText(String((bd.hits || []).length), w - 2, y0 + LH / 2 + 3); x.textAlign = 'left';
    } else if (d.specBuilding) {
      x.fillStyle = '#575d6d'; x.font = '8.5px ' + mono; x.fillText(`building spectrogram ${Math.round((d.specProg || 0) * 100)}%`, lx + 6, y0 + LH / 2 + 3);
      x.fillStyle = '#262a35'; x.fillRect(lx, y0 + LH - 3, lw * (d.specProg || 0), 3);
    }
    const px = lx + (t / A.dur) * lw;
    x.fillStyle = ac; x.fillRect(px, y0, 1.5, LH);
  });
}

export type AnZone = 'thr' | 'lo' | 'hi' | 'body' | 'spec' | 'lthr' | 'lane';
export interface AnHit { bd: Band | null; zone: AnZone; y0?: number; LH?: number }

export function anHit(px: number, py: number, canvas: HTMLCanvasElement | null = analysisCanvas): AnHit | null {
  const g = anGeom(canvas);
  if (!g) return null;
  if (py < g.specH - g.axisH) {
    for (const bd of [...E.bands].reverse()) {
      const x0 = fx(bd.lo, g);
      const x1 = fx(bd.hi, g);
      const ty = dbY(bd.thr, g);
      if (px < x0 - 5 || px > x1 + 5) continue;
      if (Math.abs(py - ty) < 6) return { bd, zone: 'thr' };
      if (Math.abs(px - x0) < 6) return { bd, zone: 'lo' };
      if (Math.abs(px - x1) < 6) return { bd, zone: 'hi' };
      return { bd, zone: 'body' };
    }
    return { bd: null, zone: 'spec' };
  }
  const i = Math.floor((py - g.laneY) / g.laneH);
  const bd = E.bands[i];
  if (!bd) return null;
  const y0 = g.laneY + i * g.laneH;
  const LH = g.laneH - 8;
  const thrY = y0 + LH * (1 - (bd.thr + AN_DB) / AN_DB);
  return { bd, zone: px > g.LX && Math.abs(py - thrY) < 6 ? 'lthr' : 'lane', y0, LH };
}
