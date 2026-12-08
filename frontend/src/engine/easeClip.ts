/**
 * COPY EASE / PASTE EASE — one segment's interpolation held to put on others (the dialog's Copy ease on a SEGMENT, then
 * Paste ease or Ctrl+Shift+V onto the selected keys' segments, modeTargetsFor's). A clipboard of its own, apart from
 * the keys' clipboard: copying an ease never replaces copied keys. It holds the mode exactly as the key carries it — a
 * hand-made `bend:0.3456` keeps every digit (never re-rounded through segmentModeString), a key that says nothing
 * copies the lane's default spelled out, so it plays the same on a lane whose default differs. No undo, no log, no
 * store in here: the caller takes the step and says what happened. Reads nothing from another module at load.
 */
import type { KfPoint, KfTrack } from './state';
import { bendTau, easeSlopes, isNamedMode, segmentModeString } from './parameterEvaluation';
import { MODE_UI } from './modeUi';
import { keyMode, setSegmentModes } from './kfEdit';

/** The copied ease: a mode string a key can carry, or null before the first copy. */
let clip: string | null = null;

/**
 * The ease the segment starting at `key` plays with, as a key would carry it: its own mode when it is one of the five
 * or a valid bend (verbatim), else the lane's default spelled out (keyMode). A mode no one can play (malformed, a bend
 * under BEND_MIN) copies what playback makes of it instead — never the broken string.
 */
export function easeOf(key: KfPoint, tr: Pick<KfTrack, 'smooth'>): string {
  const m = key[2];
  if (!m) return keyMode(key, tr);
  if (isNamedMode(m) || Number.isFinite(bendTau(m))) return m;
  return segmentModeString(key, tr.smooth);
}

/** Hold the ease of the segment starting at `key`; returns it. */
export function copyEase(key: KfPoint, tr: Pick<KfTrack, 'smooth'>): string {
  clip = easeOf(key, tr);
  return clip;
}

/** The held ease, or null when nothing was copied. */
export function easeClipboard(): string | null {
  return clip;
}

/**
 * An ease as the menus name it: 'Linear' … 'Ease Out', a bend as 'Bend +0.40 out' / 'Bend −0.25 in' (τ to 2 decimals), an
 * EASE as 'Ease 1.25 → 0.80' (its clamped slopes, 2 decimals) [0.26.0]; anything else is the string itself.
 */
export function easeLabel(mode: string): string {
  for (const m of MODE_UI) if (m.mode === mode) return m.label;   // the five named modes, as the menus name them
  const tau = bendTau(mode);
  if (Number.isFinite(tau)) return `Bend ${tau > 0 ? '+' : '−'}${Math.abs(tau).toFixed(2)} ${tau > 0 ? 'out' : 'in'}`;
  const s = easeSlopes(mode);
  if (s) return `Ease ${s[0].toFixed(2)} → ${s[1].toFixed(2)}`;
  return mode;
}

/** Put the held ease on the segments starting at `segs`. Returns how many keys changed (0 with nothing copied). */
export function pasteEase(segs: readonly KfPoint[]): number {
  if (!clip) return 0;
  return setSegmentModes(segs, clip);
}
