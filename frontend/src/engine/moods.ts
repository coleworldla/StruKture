/**
 * MOODS — companion to KEYFRAMES. A mood is a state (calm, chaotic, tense…)
 * described as per-track reshaping: gain, offset, invert. Its fader (0–100 %)
 * blends every keyframe track's output toward the reshaped motion — a blend of
 * the motion itself, applied after the keys are sampled, so the keys stay
 * editable. Moods stack in order, so Chaos can hold at 30 % while Calm swells
 * over the top. Tracks are matched by name (else id), which lets a mood saved
 * as a device preset mass-adjust the tracks of the next project too.
 */
import { create } from 'zustand';
import { E, type KfTrack } from './state';
import { SECCOLORS } from './analysis';
import { markDirty } from './tick';
import { markProjectDirty } from './projectStore';
import { LS, readJSON, writeJSON } from '@/persist/local';
import { log } from '@/log/log';
import { applyMoods, moodKeyOf } from './parameterEvaluation';

export interface MoodMod {
  /** multiplies the track value (0–2) */
  gain: number;
  /** added after the gain (−1…1) */
  offset: number;
  /** flips the track before gain / offset */
  invert: boolean;
}

export interface Mood {
  id: string;
  name: string;
  color: string;
  /** fader 0–1: how far the composition is pulled toward this mood */
  weight: number;
  /** per-track reshaping keyed by `trackKey` */
  mods: Record<string, MoodMod>;
}

interface MoodsState { moods: Mood[]; rev: number }
export const useMoods = create<MoodsState>(() => ({ moods: [], rev: 0 }));

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
let seq = 1;
const mid = () => 'mood' + Date.now().toString(36) + (seq++).toString(36);

/** Named tracks match by name (portable across songs and projects); unnamed ones by id; a lane renamed to a Notch label keeps the key it had (`moodKey`). */
export function trackKey(tr: Pick<KfTrack, 'id' | 'name' | 'moodKey'>): string {
  return moodKeyOf(tr);
}

export const DEFAULT_MOD = (): MoodMod => ({ gain: 1, offset: 0, invert: false });

export function moods(): Mood[] {
  return useMoods.getState().moods;
}

function bump(dirty = true) {
  useMoods.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  if (dirty) markProjectDirty('project');
}

/** Reshape one sampled track value through every active mood, in order. */
export function moodOutput(tr: Pick<KfTrack, 'id' | 'name' | 'moodKey'>, v: number, list: Mood[] = useMoods.getState().moods): number {
  return applyMoods(trackKey(tr), v, list);   // the stack itself is in the pure evaluator, shared with the export
}

/** True when some mood with weight > 0 reshapes this track (drawKf draws the output ghost). */
export function moodTouches(tr: Pick<KfTrack, 'id' | 'name' | 'moodKey'>): boolean {
  const key = trackKey(tr);
  return useMoods.getState().moods.some((m) => m.weight > 0 && m.mods[key]);
}

export function activeMoods(): Mood[] {
  return useMoods.getState().moods.filter((m) => m.weight > 0);
}

export function addMood(name = ''): Mood {
  const list = useMoods.getState().moods;
  const m: Mood = { id: mid(), name: name || `Mood ${list.length + 1}`, color: SECCOLORS[(list.length + 1) % SECCOLORS.length], weight: 0, mods: {} };
  // start from the current tracks so the sliders have rows to edit
  for (const tr of E.kfTracks) m.mods[trackKey(tr)] = DEFAULT_MOD();
  useMoods.setState({ moods: [...list, m] });
  log('info', 'moods', `"${m.name}" added · shape how each track should move, then pull its fader`);
  bump();
  return m;
}

export function removeMood(id: string): void {
  const m = useMoods.getState().moods.find((x) => x.id === id);
  useMoods.setState((s) => ({ moods: s.moods.filter((x) => x.id !== id) }));
  if (m) log('info', 'moods', `"${m.name}" removed`);
  bump();
}

export function renameMood(id: string, name: string): void {
  useMoods.setState((s) => ({ moods: s.moods.map((m) => (m.id === id ? { ...m, name: name.trim() || m.name } : m)) }));
  bump();
}

export function setMoodColor(id: string, color: string): void {
  useMoods.setState((s) => ({ moods: s.moods.map((m) => (m.id === id ? { ...m, color } : m)) }));
  bump();
}

/** The fader. Frequent (MIDI, drag) — marks the project dirty only when it settles. */
let weightTimer: ReturnType<typeof setTimeout> | null = null;
export function setMoodWeight(id: string, w: number): void {
  const weight = clamp01(Number.isFinite(w) ? w : 0);
  useMoods.setState((s) => ({ moods: s.moods.map((m) => (m.id === id ? { ...m, weight } : m)), rev: s.rev + 1 }));
  markDirty();
  if (weightTimer) clearTimeout(weightTimer);
  weightTimer = setTimeout(() => { weightTimer = null; markProjectDirty('project'); }, 400);
}

export function setMoodMod(id: string, key: string, patch: Partial<MoodMod>): void {
  useMoods.setState((s) => ({ moods: s.moods.map((m) => (m.id === id ? { ...m, mods: { ...m.mods, [key]: { ...(m.mods[key] || DEFAULT_MOD()), ...patch } } } : m)) }));
  bump();
}

export function clearMoodMod(id: string, key: string): void {
  useMoods.setState((s) => ({ moods: s.moods.map((m) => { if (m.id !== id) return m; const mods = { ...m.mods }; delete mods[key]; return { ...m, mods }; }) }));
  bump();
}

/** Move a mood up / down the stack (moods apply in order). */
export function moveMood(id: string, dir: -1 | 1): void {
  const list = [...useMoods.getState().moods];
  const i = list.findIndex((m) => m.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= list.length) return;
  [list[i], list[j]] = [list[j], list[i]];
  useMoods.setState({ moods: list });
  bump();
}

export function allMoodsOff(): void {
  useMoods.setState((s) => ({ moods: s.moods.map((m) => ({ ...m, weight: 0 })) }));
  log('info', 'moods', 'all faders → 0');
  bump();
}

/** Project load / new project (no dirty mark). */
export function setMoods(list: Mood[]): void {
  useMoods.setState({ moods: clone(list).map((m) => ({ ...m, weight: clamp01(Number(m.weight) || 0), mods: m.mods || {} })) });
  bump(false);
}

// ---------- device presets (outlive the project) ----------

export interface MoodPreset { name: string; color: string; mods: Record<string, MoodMod>; savedAt: string }

export function moodPresets(): MoodPreset[] {
  return readJSON<MoodPreset[]>(LS.moodPresets, []).filter((p) => p && typeof p.name === 'string');
}

/** Save a mood's shaping (by track name) to this device; unnamed tracks are dropped since their ids are per song. */
export function saveMoodPreset(id: string): MoodPreset | null {
  const m = useMoods.getState().moods.find((x) => x.id === id);
  if (!m) return null;
  const mods: Record<string, MoodMod> = {};
  for (const [k, v] of Object.entries(m.mods)) if (k.startsWith('name:')) mods[k] = { ...v };
  const preset: MoodPreset = { name: m.name, color: m.color, mods, savedAt: new Date().toISOString() };
  const list = moodPresets().filter((p) => p.name.toLowerCase() !== m.name.toLowerCase());
  writeJSON(LS.moodPresets, [...list, preset]);
  log('info', 'moods', `preset "${m.name}" saved · ${Object.keys(mods).length} named track${Object.keys(mods).length === 1 ? '' : 's'} · Settings › LOOK has nothing to do with it, it lives with this device`);
  useMoods.setState((s) => ({ rev: s.rev + 1 }));
  return preset;
}

export function deleteMoodPreset(name: string): void {
  writeJSON(LS.moodPresets, moodPresets().filter((p) => p.name.toLowerCase() !== name.toLowerCase()));
  useMoods.setState((s) => ({ rev: s.rev + 1 }));
}

/** Add a preset as a new mood; tracks of the current song that share a name pick up its shaping. */
export function loadMoodPreset(name: string): Mood | null {
  const p = moodPresets().find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!p) return null;
  const list = useMoods.getState().moods;
  const m: Mood = { id: mid(), name: p.name, color: p.color || SECCOLORS[list.length % SECCOLORS.length], weight: 0, mods: clone(p.mods) };
  for (const tr of E.kfTracks) { const k = trackKey(tr); if (!m.mods[k]) m.mods[k] = DEFAULT_MOD(); }
  useMoods.setState({ moods: [...list, m] });
  const matched = E.kfTracks.filter((tr) => p.mods[trackKey(tr)]).length;
  log('info', 'moods', `preset "${p.name}" loaded · matches ${matched} of ${E.kfTracks.length} tracks by name`);
  bump();
  return m;
}
