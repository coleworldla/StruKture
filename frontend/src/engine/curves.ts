import { beatToSeconds, bpmAt, tempoGridLines } from './tempoMap';
/**
 * Curve library — lane curve configs, the behaviour processor `processed()`, baking, and the ★ preset
 * library (the device's and the open project's). The pure curve maths (the prototype's `snCurveVal`, the
 * AHEasing port, bezier, `sampleShape`, `ease`, `presetVal`) is engine/curveMath.ts, re-exported here so
 * every import of it from this module stays as it was — engine/kfGen and workers take it from curveMath.ts.
 */
import { create } from 'zustand';
import { E, type LaneCfg, type SigNote } from './state';
import { FPS } from './analysis';
import { LANES } from './draw';
import { LS, readJSON, writeJSON } from '@/persist/local';
import { log } from '@/log/log';
import { markProjectDirty } from './projectStore';
import { clamp01, ease, sampleShape, snCurveVal, type CurvePreset } from './curveMath';

export {
  RECIPES, SN_CURVES, BEHAVIORS, EASINGS, clamp01, bezY, sampleShape, snCurveVal, spacedCurveName, ease, presetVal, bakeFrom,
  type Easing, type CurvePreset,
} from './curveMath';

export function isEventsLane(lane: string): boolean {
  return !!LANES.find((l) => l.name === lane && l.kind === 'events');
}

/** What a lane nobody has set in CURVE LAB is set to. */
export function defaultCfg(lane: string): LaneCfg {
  return { behavior: isEventsLane(lane) ? 'Transient Pulse' : 'Envelope Follow', easing: 'easeOutCubic', bez: [0.25, 0.1, 0.75, 0.9], shape: [[0, 1, 'smooth'], [1, 0]], manual: [[0, 0.2, 'smooth'], [1, 0.8]] };
}

/** Per-lane curve config (project-wide), created on first use like the prototype's `cfg()`. */
export function cfg(lane: string): LaneCfg {
  return (E.laneCfg[lane] ??= defaultCfg(lane));
}

const RAW_KEY: Record<string, 'low' | 'bass' | 'mid' | 'high' | 'energy' | 'vocal' | 'brightness' | 'density'> = {
  LOW: 'low', BASS: 'bass', MID: 'mid', HIGH: 'high', ENERGY: 'energy', VOCAL: 'vocal', BRIGHTNESS: 'brightness', DENSITY: 'density',
};

export function rawCurve(lane: string): Float32Array | null {
  const key = RAW_KEY[lane];
  return key && E.A ? E.A.C[key] : null;
}

export interface Blend { lane: string; mode: 'ADD' | 'MULT' | 'MAX'; amt: number }

/**
 * The lane's output curve for its behaviour + easing (+ blend layer when it is
 * the selected lane). `c` overrides the lane's CURVE LAB config (GENERATOR ›
 * BEHAVIOR bakes a behaviour without changing the lane).
 */
export function processed(lane: string, blend: Blend, selLane: string, c: LaneCfg = cfg(lane)): Float32Array {
  const A = E.A;
  const n = A ? Math.ceil(A.dur * FPS) : 0;
  const out = new Float32Array(n);
  if (!A) return out;
  const raw = rawCurve(lane);
  const es = (t: number) => ease(c.easing, clamp01(t), c);
  const pulse = <P extends { t: number }>(list: P[], getAmp: (p: P) => number, pulseDur: (p: P) => number) => {
    for (const p of list) {
      const amp = getAmp(p);
      const st = Math.round(p.t * FPS);
      const len = Math.max(2, Math.round(pulseDur(p) * FPS));
      for (let k = 0; k < len && st + k < n; k++) { const v = amp * es(sampleShape(c.shape, k / len)); if (v > out[st + k]) out[st + k] = v; }
    }
  };
  const evLane = A.events[lane as 'KICK' | 'SNARE' | 'HAT'];
  switch (c.behavior) {
    case 'Envelope Follow':
      if (raw) for (let i = 0; i < n; i++) out[i] = es(raw[i]);
      else pulse(evLane || [], (p) => p.intensity, (p) => p.dur);
      break;
    case 'Beat Pulse':
      pulse(A.beats.map((t) => ({ t })), (p) => (raw ? raw[Math.min(n - 1, Math.round(p.t * FPS))] : 0.9), (p) => 60 / bpmAt(A, p.t) * 0.9);
      break;
    case 'Transient Pulse':
      pulse(raw ? A.allEvents : (evLane || A.allEvents), (p) => p.intensity || 0.8, (p) => Math.max(0.25, p.dur || 0.3));
      break;
    case 'Section Ramp':
      for (const s of A.sections) { const a = Math.round(s.start * FPS); const b = Math.min(n, Math.round(s.end * FPS)); for (let i = a; i < b; i++) out[i] = es((i - a) / (b - a || 1)); }
      break;
    case 'Marker Ramp': {
      const mk = [...A.downbeats, A.dur];
      for (let m = 0; m < mk.length - 1; m++) { const a = Math.round(mk[m] * FPS); const b = Math.min(n, Math.round(mk[m + 1] * FPS)); for (let i = a; i < b; i++) out[i] = es((i - a) / (b - a || 1)); }
      break;
    }
    case 'Step Sequence': {
      const points = [0, ...tempoGridLines(A, 0, A.totalBeats, 0.5).map((p) => beatToSeconds(A, p.beat)), ...(A.tempoMap ?? []).map((r) => r.start), A.dur];
      const bounds = [...new Set(points.map((t) => Math.max(0, Math.min(n, Math.round(t * FPS)))))].sort((a, b) => a - b);
      for (let k = 0; k < bounds.length - 1; k++) {
        const s0 = bounds[k], s1 = bounds[k + 1];
        let sum = 0;
        for (let j = s0; j < s1; j++) sum += raw ? raw[j] : A.flux[j];
        out.fill(es(sum / (s1 - s0 || 1)), s0, s1);
      }
      break;
    }
    case 'Manual Envelope':
      for (let i = 0; i < n; i++) out[i] = sampleShape(c.manual, i / n);
      break;
    default: break;
  }
  if (blend.lane !== 'none' && lane === selLane) {
    const other = rawCurve(blend.lane);
    if (other) {
      const a = blend.amt;
      for (let i = 0; i < n; i++) {
        const o = other[i];
        out[i] = blend.mode === 'ADD' ? Math.min(1, out[i] + o * a) : blend.mode === 'MULT' ? out[i] * (1 - a + o * a) : Math.max(out[i], o * a);
      }
    }
  }
  return out;
}

/** Eight-point envelope of a curve around an event (MIDI inspector, milestone 6). */
export function evCurveAround(t: number, dur: number, key: 'energy' | 'brightness'): [number, number][] {
  const A = E.A;
  if (!A) return [];
  const arr = A.C[key];
  const n = arr.length;
  const out: [number, number][] = [];
  for (let k = 0; k <= 7; k++) { const i = Math.min(n - 1, Math.round((t + (k / 7) * dur) * FPS)); out.push([k / 7, arr[i]]); }
  return out;
}

// ---------- baking ----------

/** First edit of a preset note bakes it to two endpoints so the first double-click adds exactly one point. */
export function bakePreset(nn: SigNote): void {
  const v = (t: number) => Math.round(clamp01(snCurveVal(nn.curve, t)) * 100) / 100;
  nn.kf = [[0, v(0), 'smooth'], [1, v(1)]];
}

export function bakeAnalysis(nn: SigNote, lane: string): void {
  const A = E.A;
  if (!A) return;
  const raw = rawCurve(lane) || A.C.energy;
  const n = raw.length;
  const vals: number[] = [];
  let mx = 0.001;
  for (let i = 0; i <= 16; i++) { const t = beatToSeconds(A, nn.start + (i / 16) * nn.dur); const v = raw[Math.min(n - 1, Math.round(t * FPS))]; vals.push(v); if (v > mx) mx = v; }
  nn.kf = [];
  for (let i = 0; i <= 16; i++) nn.kf.push([i / 16, Math.round((vals[i] / mx) * 100) / 100]);
}

// ---------- ★ user presets: the device's (localStorage strukture-curve-presets-v1) and the open project's ----------

/**
 * The device library is written by the user's own + SAVE and delete, and by nothing else — never by a project
 * [0.23.1]. Opening a project used to replace the list with the project's without reading the device, and the
 * next + SAVE or delete wrote that list over it: a device with ★ A and ★ B opened a show saved with ★ C, saved
 * ★ D, and held [C, D] — A and B gone, from every project. Now CURVE LAB shows the device's presets, then the
 * open project's that the device does not have; a project's own preset stays the project's (shown, used, saved
 * back into the project with the rest) and is not copied onto the device unless the user keeps it there (its ☆ tile's
 * right-click › KEEP ON THIS COMPUTER adds it as it is, and it is the device's from then on).
 *
 * A save writes every preset shown into the .struk, so a change to that list is a change to the project: add and
 * remove mark it dirty whenever the list a save would write is not the list it was [0.23.1]. A deleted project preset
 * used to leave `dirty` false — nothing saved, and the preset was back the next time the show was opened. Keeping a
 * ☆ on the device leaves the list as it was — the same preset in the same place, now the device's — and marks nothing.
 * A project being opened or closed (setProject) is not an edit: the list it shows is the file's.
 */
interface CurvePresetStore {
  /**
   * what CURVE LAB shows: the device's presets, then the open project's that the device does not have (each shape once)
   * — a ☆ kept on the device stays where it was shown until the list is next laid out (a preset saved or deleted, a project opened)
   */
  presets: CurvePreset[];
  /** parallel to `presets`: true for a preset only the open project carries */
  fromProject: boolean[];
  /** the presets the open project's file carries */
  project: CurvePreset[];
  /** + SAVE, and a ☆ tile's KEEP ON THIS COMPUTER: onto the device */
  add: (p: CurvePreset) => void;
  /** delete what CURVE LAB shows at `i`: from the device when it is the device's, and from the project's own either way */
  remove: (i: number) => void;
  /** a project was opened: its presets are shown beside the device's — the device's are not touched */
  setProject: (list: readonly CurvePreset[]) => void;
}

const validPresets = (v: unknown): CurvePreset[] =>
  (Array.isArray(v) ? v.filter((p): p is CurvePreset => !!p && typeof p === 'object' && typeof (p as CurvePreset).name === 'string') : []);

/** The device's presets as stored now — read afresh on every write, so a list written since boot is not lost. */
function deviceLibrary(): CurvePreset[] { return validPresets(readJSON<unknown>(LS.curvePresets, [])); }

/** A preset's identity: what it is, not where it came from — the same shape under the same name is one preset. */
export function presetKey(p: CurvePreset): string {
  return JSON.stringify([p.name, p.kind, p.curve ?? null, p.kf ?? null, p.easing ?? null, p.bez ?? null, p.manual ?? null]);
}

function shown(device: CurvePreset[], project: CurvePreset[]): Pick<CurvePresetStore, 'presets' | 'fromProject' | 'project'> {
  const seen = new Set(device.map(presetKey));
  const own = project.filter((p) => { const k = presetKey(p); if (seen.has(k)) return false; seen.add(k); return true; });
  return { presets: [...device, ...own], fromProject: [...device.map(() => false), ...own.map(() => true)], project };
}

/** What a save would write into the project (serializeProject takes `presets`), as one comparable string. */
const savedList = (list: readonly CurvePreset[]): string => JSON.stringify(list.map(presetKey));

export const useCurvePresets = create<CurvePresetStore>((set, get) => {
  /** Show `next`, and mark the project when what its next save writes is not what it was. */
  const show = (next: ReturnType<typeof shown>) => {
    const before = savedList(get().presets);
    set(next);
    if (savedList(next.presets) !== before) markProjectDirty('project');
  };
  return {
    ...shown(deviceLibrary(), []),
    add: (p) => {
      const device = [...deviceLibrary(), p];
      writeJSON(LS.curvePresets, device);
      const { presets, fromProject, project } = get();
      const k = presetKey(p);
      // ☆ › Keep on this computer: the preset shown as the project's IS this one — it stays where it is shown, the
      // device's now. Laid out again it moved into the device's block ([A, C, D] read [A, D, C]): the tile jumped, and
      // the list a save writes changed order, so the project was marked dirty and autosaved reordered for nothing
      const kept = presets.findIndex((q, i) => fromProject[i] && presetKey(q) === k);
      if (kept >= 0) set({ fromProject: fromProject.map((own, i) => own && i !== kept) });
      else show(shown(device, project));
      log('info', 'curves', `${kept >= 0 ? 'kept' : 'saved'} preset · ${p.name}`);
    },
    remove: (i) => {
      const { presets, fromProject, project } = get();
      const p = presets[i];
      if (!p) return;
      const k = presetKey(p);
      const device = deviceLibrary();
      if (!fromProject[i]) {
        const at = device.findIndex((d) => presetKey(d) === k);
        if (at >= 0) { device.splice(at, 1); writeJSON(LS.curvePresets, device); }
      }
      // the project's copy goes too — or a deleted preset would come straight back as the project's
      show(shown(device, project.filter((q) => presetKey(q) !== k)));
    },
    setProject: (list) => set(shown(deviceLibrary(), validPresets(list))),
  };
});
