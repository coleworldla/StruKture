/**
 * LIVE ANALYSIS canvas: the ANALYSIS layout (log spectrum + band overlays +
 * one lane per band) fed by the live 64-band frame; lanes scroll the last
 * ten seconds of each band's level with its threshold and hit ticks.
 */
import { E } from './state';
import { AN_DB, AN_FMIN, AN_FMAX } from './bands';
import { anGeom, dbY, fx, xf } from './drawAnalysis';
import { cv } from './draw';
import { LIVE_BANDS, LIVE_HIST, liveBandLevel01, liveHistory, liveHistPos, liveHitTimes, liveRunning, liveSpec, liveStatus } from './live';

let liveCanvas: HTMLCanvasElement | null = null;
export function setLiveCanvas(c: HTMLCanvasElement | null): void { liveCanvas = c; }
export function getLiveCanvas(): HTMLCanvasElement | null { return liveCanvas; }

const NB = 140;
const peak = new Float32Array(NB);
const barS = new Float32Array(NB);
// filled on first draw, not at module load (an import cycle through bands.ts — see drawAnalysis.ts)
let metersReady = false;
function readyMeters(): void {
  if (metersReady) return;
  metersReady = true;
  peak.fill(-AN_DB);
  barS.fill(-AN_DB);
}

/** Interpolated live level (dB) at frequency f from the 64-band frame. */
export function liveDbAt(f: number, spec: Float32Array = liveSpec): number {
  const pos = (Math.log(Math.max(AN_FMIN, Math.min(AN_FMAX, f)) / AN_FMIN) / Math.log(AN_FMAX / AN_FMIN)) * LIVE_BANDS - 0.5;
  const b0 = Math.max(0, Math.min(LIVE_BANDS - 1, Math.floor(pos)));
  const b1 = Math.min(LIVE_BANDS - 1, b0 + 1);
  const t = Math.max(0, Math.min(1, pos - b0));
  const v = spec[b0] * (1 - t) + spec[b1] * t;
  return v * AN_DB - AN_DB;
}

export function drawLive(canvas: HTMLCanvasElement | null = liveCanvas, nowMs = performance.now()): void {
  readyMeters();
  const g = anGeom(canvas);
  const c = cv(canvas);
  if (!g || !c) return;
  const { x, w, h } = c;
  const mono = '"Red Hat Mono",monospace';
  const running = liveRunning();
  x.fillStyle = '#0b0c0f'; x.fillRect(0, 0, w, g.specH);
  for (const f of [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]) {
    const px = fx(f, g);
    x.strokeStyle = '#ffffff10'; x.beginPath(); x.moveTo(px, 4); x.lineTo(px, g.specH - g.axisH); x.stroke();
    x.fillStyle = '#575d6d'; x.font = '8.5px ' + mono; x.textAlign = 'center'; x.fillText(String(f), px, g.specH - 3);
  }
  x.textAlign = 'left';
  const bw = (w - g.SX - 8) / NB;
  for (let i = 0; i < NB; i++) {
    const db = running ? liveDbAt(xf(g.SX + (i + 0.5) * bw, g)) : -AN_DB;
    barS[i] = db > barS[i] ? db : barS[i] * 0.7 + db * 0.3;
    peak[i] = db > peak[i] ? db : peak[i] - 0.35;
    const y = dbY(barS[i], g);
    const py = dbY(peak[i], g);
    const px = g.SX + i * bw;
    const sh = Math.round(56 + ((barS[i] + AN_DB) / AN_DB) * 70);
    x.fillStyle = `rgb(${sh},${sh},${sh + 4})`; x.fillRect(px, y, Math.max(1, bw - 1), g.specH - g.axisH - y);
    x.fillStyle = '#e8eaf0'; x.fillRect(px, py, Math.max(1, bw - 1), 1);
  }
  if (!running) {
    const st = liveStatus();
    x.fillStyle = '#575d6d'; x.font = '9.5px ' + mono; x.textAlign = 'center';
    x.fillText(st.text === 'IDLE · press ● START' ? 'pick an input and press ● START to analyse it live' : st.text, w / 2, (g.specH - g.axisH) / 2 + 3);
    x.textAlign = 'left';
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
    const lv = liveBandLevel01(bd) * AN_DB - AN_DB;
    x.fillStyle = bd.color; x.font = '8.5px ' + mono; x.fillText(String(Math.round(lv + AN_DB)), x1 + 6, ty + 3);
  }
  // lanes: scrolling history per band
  x.fillStyle = '#0e0f13'; x.fillRect(0, g.laneY - 4, w, h - g.laneY + 4);
  const pos = liveHistPos();
  E.bands.forEach((bd, i) => {
    const y0 = g.laneY + i * g.laneH;
    const LH = g.laneH - 8;
    const lx = g.LX;
    const lw = w - lx - g.MW - 14;
    const sel = bd.id === E.anSel;
    x.strokeStyle = '#1c1f27'; x.beginPath(); x.moveTo(0, y0 - 4); x.lineTo(w, y0 - 4); x.stroke();
    x.fillStyle = sel ? bd.color : '#8a90a0'; x.font = (LH < 34 ? 'bold 8px ' : 'bold 9.5px ') + mono; x.fillText(bd.name.toUpperCase().slice(0, 7), 6, y0 + LH / 2 + 3);
    x.fillStyle = '#14161c'; x.fillRect(lx, y0, lw, LH);
    const ring = liveHistory(bd.id);
    const thrY = y0 + LH * (1 - (bd.thr + AN_DB) / AN_DB);
    if (ring) {
      x.beginPath(); x.moveTo(lx, y0 + LH);
      for (let px = 0; px <= lw; px++) {
        const k = (pos - LIVE_HIST + Math.round((px / lw) * (LIVE_HIST - 1)) + LIVE_HIST * 2) % LIVE_HIST;
        x.lineTo(lx + px, y0 + LH - ring[k] * LH);
      }
      x.lineTo(lx + lw, y0 + LH); x.closePath();
      x.fillStyle = '#262a35'; x.fill();
      x.save(); x.beginPath(); x.rect(lx, y0, lw, thrY - y0); x.clip(); x.fillStyle = bd.color; x.fill(); x.restore();
    }
    x.setLineDash([3, 3]); x.strokeStyle = bd.color + 'aa'; x.beginPath(); x.moveTo(lx, thrY + 0.5); x.lineTo(lx + lw, thrY + 0.5); x.stroke(); x.setLineDash([]);
    const hits = liveHitTimes.get(bd.id) || [];
    x.fillStyle = bd.color + '88';
    const span = (LIVE_HIST / 30) * 1000;
    for (const ht of hits) { const age = nowMs - ht; if (age > span) continue; x.fillRect(lx + lw - (age / span) * lw, y0, 1.5, LH); }
    x.fillStyle = '#575d6d'; x.font = '8px ' + mono; x.fillText(String(Math.round(bd.thr + AN_DB)), lx + 2, y0 + 8);
    const lv = liveBandLevel01(bd);
    const mx = w - g.MW - 6;
    x.fillStyle = '#0b0c0f'; x.fillRect(mx, y0, g.MW - 8, LH);
    x.strokeStyle = '#262a35'; x.strokeRect(mx + 0.5, y0 + 0.5, g.MW - 9, LH - 1);
    x.fillStyle = lv >= (bd.thr + AN_DB) / AN_DB ? bd.color : '#3a3f4d'; x.fillRect(mx + 2, y0 + LH - lv * (LH - 4) - 2, g.MW - 12, lv * (LH - 4));
    x.fillStyle = '#e8eaf0'; x.font = '9px ' + mono; x.textAlign = 'right'; x.fillText(String(hits.length), w - 2, y0 + LH / 2 + 3); x.textAlign = 'left';
  });
}
