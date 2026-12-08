/**
 * The route menu [0.42.0] — right-click a live value that is a route source (REALTIME, KEYFRAMES, SIGNAL NOTES, ESSENTIA,
 * DECK VIEWER, LIVE ANALYSIS, ROUTING's own readout) to make an OSC, MIDI CC, MIDI NOTE or DMX route from it. Data only:
 * where it opened, the sources it offers and which is picked; the menu itself draws from this store. Its own store, so
 * store/app.ts and a workspace reset stay as they are.
 */
import { create } from 'zustand';
import type { RouteSource } from '@/engine/routing';
import { wsX, wsY } from './wsRef';

export type RouteMenuFrom = 'ROUTING' | 'REALTIME' | 'KEYFRAMES' | 'SIGNAL NOTES' | 'ESSENTIA' | 'DECK VIEWER' | 'LIVE ANALYSIS';
export interface RouteMenuState {
  /** workspace layout px */
  x: number;
  y: number;
  sources: RouteSource[];
  /** which of the sources the menu makes the route from */
  pick: number;
  from: RouteMenuFrom;
  /** ROUTING: the row the menu opened on (it offers OVERRIDE / RELEASE OVERRIDE) */
  routeId?: string;
}
export const useRouteMenu = create<{ menu: RouteMenuState | null }>(() => ({ menu: null }));

/**
 * A right-click on a live value: preventDefault + stopPropagation ALWAYS — WebView2's own menu (with Refresh) never shows
 * there (R16) — then the menu at the pointer, in workspace coordinates. No sources: no menu.
 */
export function openRouteMenu(e: { clientX: number; clientY: number; preventDefault(): void; stopPropagation(): void }, sources: RouteSource[], from: RouteMenuFrom, opts?: { pick?: number; routeId?: string }): void {
  e.preventDefault();
  e.stopPropagation();
  if (!sources.length) return;
  openRouteMenuAt(wsX(e.clientX), wsY(e.clientY), sources, from, opts);
}

/** The menu at workspace coordinates x, y (a menu item that hands over to it: KEYFRAMES, SIGNAL NOTES). */
export function openRouteMenuAt(x: number, y: number, sources: RouteSource[], from: RouteMenuFrom, opts: { pick?: number; routeId?: string } = {}): void {
  if (!sources.length) return;
  const pick = Math.max(0, Math.min(sources.length - 1, Math.round(opts.pick ?? 0) || 0));
  useRouteMenu.setState({ menu: { x, y, sources: [...sources], pick, from, ...(opts.routeId ? { routeId: opts.routeId } : {}) } });
}

export function closeRouteMenu(): void {
  if (useRouteMenu.getState().menu) useRouteMenu.setState({ menu: null });
}
