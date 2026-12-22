import { secondsToBeat } from './tempoMap';
import { fft } from './fft';
/**
 * ANALYSIS bands: 1024-point FFT spectrogram at analysis FPS (built lazily in
 * chunks), per-band envelopes in dB with hit detection, band presets, and
 * ⚡ AUTO note generation. Ported from the prototype.
 */
import { create } from 'zustand';
import { E, allSongData, setNotes, songDataFor, type Band, type SigNote, type SongData } from './state';
import { FPS } from './analysis';
import { bumpNotes, newNoteId, pushUndo, runUndoTransaction, snLegal, totalBeats } from './notes';
import { markDirty } from './tick';
import { markProjectDirty } from './projectStore';
import { log } from '@/log/log';
import { useApp } from '@/store/app';
import { adoptLegacySpectroCache, loadSpectroCache, saveSpectroCache } from './spectroCache';

export { fft };

export const AN_N = 1024;
export const AN_FMIN = 31;
export const AN_FMAX = 16000;
export const AN_DB = 36;

export const AN_PRESETS: [string, number, number][] = [
  ['SUB', 31, 60], ['BASS', 60, 160], ['LOW', 60, 250], ['KICK', 105, 165], ['LOW MID', 250, 600], ['MID', 500, 2000],
  ['SNARE', 659, 2197], ['VOCAL', 300, 3400], ['HIGH MID', 2000, 5000], ['HAT', 3172, 7163], ['HIGH', 5000, 12000], ['AIR', 9000, 16000],
];

const BAND_PALETTE = ['#ff8a3d', '#ffc94d', '#e8a94e', '#7dd8ff', '#6ee7b7', '#b48cff', '#ff4d8f', '#5b9bd5'];

/** Bumped whenever bands change so React parts (inspector, caption) re-render. */
export const useBands = create<{ rev: number }>(() => ({ rev: 0 }));
export function bumpBands(): void {
  useBands.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  markProjectDirty('project');
}
/** The spectrogram's progress and its end: the band header shows them, no band changed — nothing to save, no canvas but the spectrum's own to draw. */
const showSpectro = () => useBands.setState((s) => ({ rev: s.rev + 1 }));


const scratch = {
  re: new Float32Array(AN_N),
  im: new Float32Array(AN_N),
  win: Float32Array.from({ length: AN_N }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (AN_N - 1))),
};

/** Hann-windowed magnitude spectrum (AN_N/2 bins) centred on time `t`. */
export function anSpectrumAt(buffer: AudioBuffer, t: number): Float32Array {
  const N = AN_N;
  const d = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const s0 = Math.max(0, Math.min(d.length - N, Math.round(t * sr) - N / 2));
  const { re, im, win } = scratch;
  for (let i = 0; i < N; i++) { re[i] = d[s0 + i] * win[i]; im[i] = 0; }
  fft(re, im);
  const out = new Float32Array(N / 2);
  for (let k = 0; k < N / 2; k++) out[k] = (Math.hypot(re[k], im[k]) * 2) / N;
  return out;
}

export function anBin(f: number, sr: number): number {
  return Math.max(1, Math.min(AN_N / 2 - 1, Math.round((f * AN_N) / sr)));
}

export function anDb(m: number): number {
  return Math.max(-AN_DB, 20 * Math.log10(Math.max(1e-6, m)));
}

export function activeSongData() {
  return E.songId ? songDataFor(E.songId) : null;
}

export function specBuilding(): boolean {
  return !!activeSongData()?.specBuilding;
}

/** the songs ⚡ AUTO was pressed on before their spectrogram was ready: each waits for its own (it was one flag, and the next song's spectrogram made the notes there) [0.64.0] */
const autoPending = new WeakSet<SongData>();

type IdleDeadline = { timeRemaining(): number };
type IdleWindow = Window & { requestIdleCallback?: (cb: (d: IdleDeadline) => void, o?: { timeout: number }) => number };

/**
 * The active song's spectrogram: from the song folder's cache when there is one
 * (~100 ms, off the main thread), else built in idle time — never more than a few
 * milliseconds per frame, so playback and the lanes stay smooth — and cached for
 * next time.
 */
export function buildSpectro(): void {
  const d = activeSongData();
  if (!d || d.spec || d.specBuilding || !d.buffer || !d.analysis) return;
  const songId = E.songId;
  if (!songId) return;
  const songName = useAppSongName(songId);
  const buffer = d.buffer;
  const n = Math.ceil(d.analysis.dur * FPS);
  const K = AN_N / 2;
  d.specBuilding = true;
  d.specProg = 0;
  showSpectro();
  const finish = (spec: { data: Float32Array; n: number }, fromCache: boolean) => {
    d.spec = spec;
    d.specBuilding = false;
    if (E.songId === songId) {
      anRecompute();
      log('info', 'analysis', fromCache ? `spectrogram restored from the song folder · ${spec.n} frames` : `spectrogram ready · ${spec.n} frames`);
    }
    if (autoPending.delete(d)) {
      if (activeSongData() === d) autoNotes();
      else if ([...allSongData().values()].includes(d)) log('warn', 'notes', `⚡ AUTO · "${songName}" is not the active song any more: no notes were made — its spectrogram is ready now, so press ⚡ AUTO there again`);
    }
    showSpectro();
    if (!fromCache) void saveSpectroCache(songId, songName, spec, K);
  };
  void loadSpectroCache(songId, K).then((cached) => {
    if (cached && cached.n === n) {
      // an earlier build's spectro.bin, of this song's length: taken, and named in its record from now on
      if (cached.legacy) void adoptLegacySpectroCache(songId);
      finish({ data: cached.data, n: cached.n }, true);
      return;
    }
    const data = new Float32Array(n * K);
    let f = 0;
    let lastBump = 0;
    const idle = (window as IdleWindow).requestIdleCallback;
    const step = (deadline?: IdleDeadline) => {
      const t0 = performance.now();
      // idle time: whatever the frame has left (2–6 ms); a plain timer gives 4 ms every 16 ms
      const budget = deadline ? Math.max(2, Math.min(6, deadline.timeRemaining())) : 4;
      while (f < n && performance.now() - t0 < budget) { data.set(anSpectrumAt(buffer, f / FPS), f * K); f++; }
      d.specProg = f / n;   // (the frame loop draws the spectrum every frame while this builds: a redraw of every canvas per step made it a slide show)
      if (t0 - lastBump > 250) { lastBump = t0; showSpectro(); } // header caption progress
      if (f < n) { if (idle) idle(step, { timeout: 200 }); else setTimeout(step, 16); return; }
      finish({ data, n }, false);
    };
    if (idle) idle(step, { timeout: 200 }); else setTimeout(step, 16);
  });
}

function useAppSongName(id: string): string {
  const s = useApp.getState().songs.find((x) => x.id === id);
  return s ? s.name : id;
}

/** Envelope (dB re. the band's 99th percentile) + hits for one band or all. */
export function anRecompute(b?: Band): void {
  const d = activeSongData();
  if (!d || !d.spec || !d.buffer) return;
  const bands = b ? [b] : E.bands;
  const K = AN_N / 2;
  const n = d.spec.n;
  const sr = d.buffer.sampleRate;
  const spec = d.spec.data;
  for (const bd of bands) {
    const k0 = anBin(bd.lo, sr);
    const k1 = Math.max(k0, anBin(bd.hi, sr));
    const raw = new Float32Array(n);
    const tmp = new Float32Array(n);
    for (let f = 0; f < n; f++) { let s = 0; for (let k = k0; k <= k1; k++) s += spec[f * K + k]; tmp[f] = s / (k1 - k0 + 1); }
    const srt = Float32Array.from(tmp).sort();
    const mx = Math.max(1e-6, srt[Math.floor((n - 1) * 0.99)]);
    for (let f = 0; f < n; f++) raw[f] = anDb(tmp[f] / mx);
    const a = Math.exp(-1 / Math.max(1, (bd.smooth || 0) * 12));
    const cur = new Float32Array(n);
    let y = raw[0];
    for (let f = 0; f < n; f++) { y = raw[f] > y ? raw[f] : y * a + raw[f] * (1 - a); cur[f] = y; }
    bd.curve = cur;
    bd.hits = hitsFor(cur, bd.thr);
  }
  markDirty();
}

/** A band's hits on its envelope: every rise over the threshold, 90 ms apart — the first frame counts as one (a song that starts on its first kick) [0.64.0]. */
export function hitsFor(cur: Float32Array, thr: number): number[] {
  const hits: number[] = [];
  let above = false;
  let last = -Infinity;
  for (let f = 0; f < cur.length; f++) { const on = cur[f] >= thr; if (on && !above && f - last > FPS * 0.09) { hits.push(f / FPS); last = f; } above = on; }
  return hits;
}

export function anBand(): Band {
  return E.bands.find((b) => b.id === E.anSel) || E.bands[0];
}

/**
 * Adding or removing a band is one undo step, project-wide like the band list itself. The step keeps the band
 * objects, so an undo brings a removed band back as it was — same id, range, threshold and computed curve —
 * and routes reading BAND·<NAME> find their source again (before, a removed band was gone for good).
 */
function bandListStep(label: string, apply: () => void): boolean {
  return runUndoTransaction<{ list: Band[]; sel: string }>({
    label, songIds: [],
    capture: () => ({ list: E.bands.slice(), sel: E.anSel }),
    signature: () => `${E.bands.map((b) => b.id).join(',')}|${E.anSel}`,
    restore: (s) => { E.bands.length = 0; E.bands.push(...s.list); E.anSel = s.sel; bumpBands(); },
    apply,
  }).changed;
}

export function anAddBand(fc?: number | null, preset?: [string, number, number]): Band {
  const f = fc || Math.sqrt(AN_FMIN * AN_FMAX);
  const color = BAND_PALETTE[E.bands.length % BAND_PALETTE.length];
  const bd: Band = preset
    ? { id: 'b' + Math.round(Math.random() * 1e6), name: preset[0], lo: preset[1], hi: preset[2], thr: -12, smooth: 0.15, color }
    : { id: 'b' + Math.round(Math.random() * 1e6), name: `BAND ${E.bands.length + 1}`, lo: Math.round(Math.max(AN_FMIN, f / 1.3)), hi: Math.round(Math.min(AN_FMAX, f * 1.3)), thr: -12, smooth: 0.15, color };
  anRecompute(bd);
  bandListStep(`add band ${bd.name}`, () => { E.bands.push(bd); E.anSel = bd.id; });
  log('info', 'analysis', `band added · ${bd.name}`);
  bumpBands();
  return bd;
}

export function anRemoveBand(): void {
  if (E.bands.length <= 1) return;
  const i = E.bands.findIndex((b) => b.id === E.anSel);
  if (i < 0) return;
  const bd = E.bands[i];
  bandListStep(`remove band ${bd.name}`, () => { E.bands.splice(i, 1); E.anSel = (E.bands[i] || E.bands[i - 1]).id; });
  log('info', 'analysis', `band removed · ${bd.name} (Ctrl+Z brings it back)`);
  bumpBands();
}

/** Bands publish as routing sources `AN·<NAME>` (milestone 5). */
export function bandLevel01(bd: Band, t: number): number {
  if (!bd.curve) return 0;
  const v = bd.curve[Math.max(0, Math.min(bd.curve.length - 1, Math.round(t * FPS)))];
  return Math.max(0, Math.min(1, (v + AN_DB) / AN_DB));
}

const DRUMISH = /kick|snare|hat|drum|perc|clap/i;
const LANE_DEFAULT_BANDS: Record<string, [number, number, number]> = {
  drums: [105, 165, -14], bass: [40, 120, -12], low: [120, 300, -12], mid: [300, 2000, -10], high: [4000, 12000, -10], vocals: [200, 3400, -8], vocal: [200, 3400, -8],
};

/** Curve for a hit from its sustain/rise (beats) — prototype classification. */
export function autoCurveFor(rise: number, durB: number, sus: number): string {
  return rise > durB * 0.5 ? 'ramp' : sus < 0.35 ? 'hit' : sus < 1 ? 'pluck' : sus < 2.5 ? 'slow' : 'hold';
}

/**
 * ⚡ AUTO: every lane gets an analysis band (created with defaults per lane
 * name), band curves are recomputed, and each band hit becomes one note with
 * velocity from level above threshold and a curve from the envelope shape.
 * Earlier auto notes on touched lanes are replaced; hand-placed notes stay.
 */
export function autoNotes(): void {
  const d = activeSongData();
  if (!d || !d.analysis) { log('warn', 'notes', 'auto: load a song first'); return; }
  if (!d.spec) {
    autoPending.add(d);
    buildSpectro();
    log('info', 'notes', 'analysing song — notes will auto-generate when the spectrogram is ready');
    bumpBands();
    return;
  }
  pushUndo();
  const A = d.analysis;
  const tb = totalBeats();
  let made = 0;
  for (const l of E.lanes) {
    const k = l.name.toLowerCase();
    if (E.bands.some((b) => b.name.toLowerCase() === k || (k === 'drums' && DRUMISH.test(b.name)))) continue;
    const def = LANE_DEFAULT_BANDS[k] || [100, 4000, -10];
    E.bands.push({ id: 'b' + Math.round(Math.random() * 1e6), name: l.name.toUpperCase(), lo: def[0], hi: def[1], thr: def[2], smooth: 0.25, color: l.color });
  }
  anRecompute();
  let notes = E.notes;
  const cleared = new Set<number>();
  for (const b of E.bands) {
    if (!b.curve || !b.hits) continue;
    let lane = E.lanes.findIndex((l) => l.name.toLowerCase() === b.name.toLowerCase());
    if (lane < 0 && DRUMISH.test(b.name)) lane = E.lanes.findIndex((l) => /drum/i.test(l.name));
    if (lane < 0) { E.lanes.push({ name: b.name, color: b.color || BAND_PALETTE[E.lanes.length % BAND_PALETTE.length] }); lane = E.lanes.length - 1; }
    if (!cleared.has(lane)) { cleared.add(lane); notes = notes.filter((n) => !(n.lane === lane && n.auto)); }
    const curve = b.curve;
    const hits = b.hits;
    hits.forEach((ht, i) => {
      const f0 = Math.round(ht * FPS);
      const fEnd = i < hits.length - 1 ? Math.round(hits[i + 1] * FPS) : curve.length;
      let f = f0;
      let pk = curve[f0];
      let pkF = f0;
      while (f < fEnd && f < f0 + FPS * 4 && curve[f] >= b.thr) { if (curve[f] > pk) { pk = curve[f]; pkF = f; } f++; }
      const sus = secondsToBeat(A, f / FPS) - secondsToBeat(A, f0 / FPS);
      const rise = secondsToBeat(A, pkF / FPS) - secondsToBeat(A, f0 / FPS);
      const durB = Math.max(0.5, Math.round(Math.min(4, Math.max(sus, 0.5)) * 2) / 2);
      const curveName = autoCurveFor(rise, durB, sus);
      const vel = Math.max(0.15, Math.min(1, (pk - b.thr) / Math.max(6, -b.thr)));
      const want = Math.round((secondsToBeat(A, ht)) * 2) / 2;
      const start = snLegal(lane, '', want, durB, notes, tb);
      if (start + durB > tb || Math.abs(start - want) > durB) return;
      const nn: SigNote = { id: newNoteId(), lane, start, dur: durB, label: `${b.name} ${i + 1}`, velocity: Math.round(vel * 100) / 100, curve: curveName, auto: true };
      notes.push(nn);
      made++;
    });
  }
  setNotes(notes);
  log('info', 'notes', `auto-generated ${made} notes across ${E.lanes.length} lanes from ${E.bands.length} analysis bands`);
  bumpBands();
  bumpNotes();
}
