/**
 * The workspace element — menus, cards and float placement are positioned
 * relative to it. Coordinates coming from pointer events are viewport px;
 * the workspace lays its children out in layout px, which differ by the UI
 * scale (CSS zoom). `wsX/wsY` convert a client coordinate into workspace
 * layout px; `wsSize` is the workspace size in layout px.
 */
import { uiZoom } from './uiScale';

export const wsRef: { current: HTMLDivElement | null } = { current: null };

export function wsRect(): DOMRect {
  return wsRef.current?.getBoundingClientRect() ?? new DOMRect(0, 0, 1200, 700);
}

export function wsSize(): { w: number; h: number } {
  const el = wsRef.current;
  return { w: el?.clientWidth || 1200, h: el?.clientHeight || 700 };
}

export function wsX(clientX: number): number {
  return (clientX - wsRect().left) / uiZoom();
}

export function wsY(clientY: number): number {
  return (clientY - wsRect().top) / uiZoom();
}
