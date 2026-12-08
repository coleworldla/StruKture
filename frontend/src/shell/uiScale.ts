/**
 * UI scale (device-local): zooms the whole workspace so it fits small laptops
 * or reads well on dense screens. Ctrl + / Ctrl − / Ctrl 0, or Settings › LOOK.
 */
import { create } from 'zustand';
import { LS, readNumber, writeNumber } from '@/persist/local';
import { log } from '@/log/log';

export const UI_SCALES = [70, 80, 90, 100, 110, 125, 150] as const;

function clampScale(p: number): number {
  return Math.max(50, Math.min(200, Math.round(Number.isFinite(p) && p > 0 ? p : 100)));
}

export const useUiScale = create<{ pct: number }>(() => ({ pct: clampScale(readNumber(LS.uiScale, 100)) }));

export function applyUiScale(pct = useUiScale.getState().pct): void {
  // Zoom the app root and stretch it by the inverse so it still fills the window.
  const root = (document.getElementById('root') || document.documentElement) as HTMLElement & { style: CSSStyleDeclaration & { zoom?: string } };
  const z = pct / 100;
  root.style.zoom = pct === 100 ? '' : String(z);
  root.style.width = pct === 100 ? '' : `${100 / z}%`;
  root.style.height = pct === 100 ? '' : `${100 / z}%`;
  window.dispatchEvent(new Event('resize'));
}

export function setUiScale(pct: number, announce = true): void {
  const p = clampScale(pct);
  useUiScale.setState({ pct: p });
  writeNumber(LS.uiScale, p);
  applyUiScale(p);
  if (announce) log('info', 'look', `UI scale → ${p}%`);
}

/** Step to the next / previous preset (Ctrl + / Ctrl −). */
export function stepUiScale(dir: 1 | -1): void {
  const cur = useUiScale.getState().pct;
  const list = [...UI_SCALES];
  let next = cur;
  if (dir > 0) next = list.find((s) => s > cur) ?? list[list.length - 1];
  else next = [...list].reverse().find((s) => s < cur) ?? list[0];
  if (next !== cur) setUiScale(next);
}

/** Current page zoom factor (1 at 100 %). Pointer/viewport px ÷ this = layout px. */
export function uiZoom(): number {
  return useUiScale.getState().pct / 100;
}
