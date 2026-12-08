/**
 * LIVE OVERRIDE [0.42.0] — a route's output set by hand: double-click its live value in ROUTING (or set_route_override).
 * Runtime only, beside routeValues: never on Mapping, never saved, never in undo, templates or DUPLICATE (D9). A leaf
 * (zustand and types): gateRuntime.ts sets and releases, routeLive (routing.ts) reads.
 */
import { create } from 'zustand';
import type { GateWire } from './gateState';
import type { RouteKindChoice } from './routing';

/** LIVE OVERRIDE [0.42.0]: a route's output set by hand. Never on Mapping, never saved, never in undo, templates or DUPLICATE. */
export interface RouteOverrideEntry {
  value: number;
  by: 'ui' | 'mcp';
  /** when it was set (Date ms) */
  at: number;
  /** where its last send went */
  wire: GateWire | null;
  /** the route's kind as it was set: a route whose kind changes since has its OVERRIDE released */
  kind?: RouteKindChoice;
}
export const routeOverrides = new Map<string, RouteOverrideEntry>();
/** ROUTING rows re-render on rev */
export const useRouteOverrides = create<{ rev: number }>(() => ({ rev: 0 }));
export function routeOverrideOf(id: string): number | null {
  return routeOverrides.get(id)?.value ?? null;
}
export function overriddenIds(): string[] {
  return [...routeOverrides.keys()];
}
/** rev + 1 only: the row and its strip are React, the meter is written every frame — no canvas reads an OVERRIDE, so nothing marks the frame dirty */
export function bumpOverrides(): void {
  useRouteOverrides.setState((s) => ({ rev: s.rev + 1 }));
}
