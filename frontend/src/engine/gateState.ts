/**
 * BEAT GATES [0.42.0] — each gated route's gate as the edge engine left it this frame (open or closed, and why), and the
 * wires an opening is closed on. A leaf (type-only imports): the edge engine (gateEdges.ts) is the only writer (D4: the
 * sender advances, every reader — the row's meter, the sender, get_route_values — reads).
 */
import type { OscArgType } from './routing';
import type { MidiSendPort } from './noteOut';
import type { GateTrigger } from './routeGate';
import type { RouteInts } from './routeInts';

export type GateClosedWhy = 'between' | 'stopped' | 'scrubbing' | 'switching' | 'no-song' | 'no-grid' | 'deck-stopped'
  | 'deck-no-grid' | 'blackout' | 'override' | 'no-trigger' | 'no-output' | 'bad-address' | 'missing';
/** where an opening went — its close goes to the same place, whatever the route says by then */
export type GateWire =
  | { kind: 'osc'; host: string; port: number; address: string; argType: OscArgType; ints?: RouteInts; dest: string }
  | { kind: 'cc'; ch: number; cc: number }
  | { kind: 'note'; port: MidiSendPort; ch: number; note: number }
  | { kind: 'dmx'; universe: number; ch: number };
export type GateEdgeWhy = 'fire' | 'natural' | 'retrigger' | 'stopped' | 'scrubbing' | 'switching' | 'no-song' | 'no-grid'
  | 'deck-stopped' | 'deck-no-grid' | 'seek' | 'loop' | 'rearm' | 'changed' | 'left' | 'missing' | 'blackout' | 'override'
  | 'no-trigger' | 'panic' | 'project' | 'quit';
export interface GateEdge { routeId: string; src: string; edge: 'open' | 'close'; value: number; wire: GateWire; why: GateEdgeWhy }
export interface GateView { open: boolean; /** the opening's value (RESPONSE, INT applied) */ value: number | null; why: GateClosedWhy | null }

/** written by gateEdges.ts ONLY (D4: the sender advances, every reader reads) */
export const gateViews = new Map<string, GateView>();
export function gateViewOf(id: string): GateView | null {
  return gateViews.get(id) ?? null;
}
export function setGateViewForTest(id: string, v: GateView | null): void {
  if (v) gateViews.set(id, v); else gateViews.delete(id);
}

/** why a gate is closed, in the MCP's and the GATE editor's words */
export const GATE_WHY_TEXT: Record<GateClosedWhy, string> = {
  between: 'between openings',
  stopped: 'the song is stopped or paused',
  scrubbing: 'scrubbing',
  switching: 'a song is switching in',
  'no-song': 'no song is active',
  'no-grid': 'the song has no beat grid',
  'deck-stopped': 'its deck is stopped or not heard',
  'deck-no-grid': 'its deck has no beat grid',
  blackout: 'BLACKOUT is on',
  override: 'an OVERRIDE stands',
  'no-trigger': 'nothing opens it',
  'no-output': 'MIDI output is None or not connected',
  'bad-address': 'its address is no MIDI NOTE 0–127 · ch 1–16',
  missing: 'its source is gone',
};
/** the same, short, for the row's live readout (`○ next beat`); between openings: gateWhyShort names the next one */
export const GATE_WHY_SHORT: Record<GateClosedWhy, string> = {
  between: 'next beat',
  stopped: 'stopped',
  scrubbing: 'scrubbing',
  switching: 'switching',
  'no-song': 'no song',
  'no-grid': 'no beat grid',
  'deck-stopped': 'deck stopped',
  'deck-no-grid': 'no deck grid',
  blackout: 'BLACKOUT',
  override: 'OVERRIDE',
  'no-trigger': 'never opens',
  'no-output': 'no MIDI out',
  'bad-address': 'bad note address',
  missing: 'no source',
};
/** The readout's short why (X18): between openings it is the opener's next one — beat, bar, phrase, section, hit, note, step. */
export function gateWhyShort(why: GateClosedWhy, trigger: GateTrigger | null | undefined): string {
  if (why !== 'between' || !trigger) return GATE_WHY_SHORT[why];
  switch (trigger.kind) {
    case 'beat': case 'bar': case 'phrase': case 'section': return `next ${trigger.kind}`;
    case 'events': return trigger.list === 'notes' ? 'next note' : 'next hit';
    case 'rise': return 'next hit';
    case 'repeat': return 'next step';
  }
}
