/**
 * LightAct's own OSC IN list → ROUTING routes, by name.
 *
 * LightAct has no list of its OSC addresses that can be read over the network — but the PROJECT stores it:
 * `OSC.Table`, one entry per line of its OSC IN window, the address LightAct generated
 * (`/la/lv/<timeline>/<layer>/<variable>` in its own spelling — `reveal_thresh` is `revealthresh`) or its
 * user typed, with the id of the control it drives. The helper's catalog brings it back resolved
 * (`catalog.osc_in`). Nothing is guessed: a route is aimed at the address LightAct already listens on.
 *
 * Linking is finding, for each address, the lane that belongs on it:
 *   song      the timeline carries the song's name (`matchTimeline`, the LIGHTACT BRIDGE panel's rule)
 *   lane      1. the lane the song's export bindings already tie to that very control (proven by the user),
 *             2. else the one lane whose name is the control's — `bloom_amt` ↔ bloom_amt, and with the layer in
 *                front where a name is on several layers: `Notch_opacity` ↔ layer Notch › Opacity.
 *             Two lanes that fit is no lane: it is picked by hand in ROUTING.
 * Pure over what it is given, so it is tested without a store.
 */
import type { LaCatalog, LaOscIn, LaVariable } from './lightactTypes';
import { validateRouteInts, type RouteInts } from './routeInts';
import type { Mapping, OscArgType } from './routing';

export interface OscLinkLane { id: string; name: string; color: string }
export interface OscLinkSong {
  id: string;
  name: string;
  lanes: OscLinkLane[];
  /** lane → control, from the song's LIGHTACT BRIDGE bindings (any project of the show: control ids live on across exports) */
  bound: { trackId: string; variableId: number; variableName: string; /** the entries a menu's lane was bound to, in its order [0.71.0] */ choices?: number[] }[];
  /** the timeline that carries this song's name, or null */
  timelineId: number | null;
}

export type OscLinkStatus = 'linked' | 'ready' | 'no-lane' | 'no-song' | 'global';
export interface OscLinkRow {
  entry: LaOscIn;
  song: OscLinkSong | null;
  lane: OscLinkLane | null;
  /** how the lane was found */
  by: 'binding' | 'name' | null;
  /** a route that already sends to this address for that song (or for every song) */
  route: Mapping | null;
  status: OscLinkStatus;
  argType: OscArgType;
  /** a whole number's own numbers: what the lane's 0–1 is sent as [0.71.0] */
  ints?: RouteInts;
}

const norm = (x: string | null | undefined) => (x ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '');

/** Float controls take a float; whole numbers and switches an int (LightAct drops a float sent to an integer input). */
export function oscArgTypeFor(nativeType: number | null): OscArgType {
  return nativeType === 2 || nativeType === 3 ? 'i' : 'f';
}

/** The lane that belongs on an address, within one song. */
export function laneForEntry(entry: LaOscIn, song: OscLinkSong): { lane: OscLinkLane; by: 'binding' | 'name' } | null {
  if (entry.variable_id !== null) {
    const hit = song.bound.filter((b) => b.variableId === entry.variable_id && norm(b.variableName) === norm(entry.variable));
    const lanes = [...new Set(hit.map((b) => b.trackId))].map((id) => song.lanes.find((l) => l.id === id)).filter((l): l is OscLinkLane => !!l);
    if (lanes.length === 1) return { lane: lanes[0], by: 'binding' };
  }
  // the most specific name first: layer + control, then the control alone, then the address's own last part
  const last = entry.address.split('/').filter(Boolean).pop() ?? '';
  for (const key of [norm(`${entry.layer ?? ''}${entry.variable ?? ''}`), norm(entry.variable), norm(last)]) {
    if (!key) continue;
    const fit = song.lanes.filter((l) => norm(l.name) === key);
    if (fit.length === 1) return { lane: fit[0], by: 'name' };
    if (fit.length > 1) return null;
  }
  return null;
}

/**
 * What a lane's 0–1 is on a whole-number control [0.71.0]: the entries its lane is bound to, else every entry of the menu, else
 * the slider's range. A switch stays 0 / 1, and a control with no numbers known here is left as every INT route is.
 */
function intsFor(entry: LaOscIn, found: { lane: OscLinkLane; by: 'binding' | 'name' } | null, song: OscLinkSong, variable: LaVariable | undefined): RouteInts | undefined {
  if (oscArgTypeFor(entry.native_type) !== 'i' || !variable) return undefined;
  const bound = found?.by === 'binding' ? song.bound.find((b) => b.trackId === found.lane.id && b.variableId === entry.variable_id)?.choices : undefined;
  const pick = bound ?? (variable.reference?.kind === 'enum' ? variable.reference.options.map((o) => o.id) : undefined);
  if (pick) return pick.join() === '0,1' ? undefined : validateRouteInts({ addr: entry.address, pick });
  return variable.range?.whole ? validateRouteInts({ addr: entry.address, min: variable.range.min, max: variable.range.max }) : undefined;
}

/** Every line of the project's OSC IN list with the song, the lane and the route that belong to it. */
export function planOscLinks(catalog: (Pick<LaCatalog, 'osc_in'> & Partial<Pick<LaCatalog, 'groups'>>) | null, songs: readonly OscLinkSong[], mappings: readonly Mapping[]): OscLinkRow[] {
  const rows: OscLinkRow[] = [];
  const variables = new Map((catalog?.groups ?? []).flatMap((g) => g.timelines).flatMap((t) => t.tracks).flatMap((t) => t.layers).flatMap((l) => l.variables).map((v) => [v.id, v]));
  for (const entry of catalog?.osc_in ?? []) {
    const argType = oscArgTypeFor(entry.native_type);
    if (entry.timeline_id === null) { rows.push({ entry, song: null, lane: null, by: null, route: routeTo(mappings, entry.address, null), status: 'global', argType }); continue; }
    const song = songs.find((s) => s.timelineId === entry.timeline_id) ?? null;
    if (!song) { rows.push({ entry, song: null, lane: null, by: null, route: routeTo(mappings, entry.address, null), status: 'no-song', argType }); continue; }
    const found = laneForEntry(entry, song);
    const route = routeTo(mappings, entry.address, song.id);
    const ints = entry.variable_id === null ? undefined : intsFor(entry, found, song, variables.get(entry.variable_id));
    rows.push({ entry, song, lane: found?.lane ?? null, by: found?.by ?? null, route, status: route ? 'linked' : found ? 'ready' : 'no-lane', argType, ...(ints ? { ints } : {}) });
  }
  return rows;
}

function routeTo(mappings: readonly Mapping[], address: string, songId: string | null): Mapping | null {
  return mappings.find((m) => m.kind === 'OSC' && m.addr === address && (!m.songId || m.songId === songId)) ?? null;
}

/** The routes LINK makes: one per ready row, aimed at LightAct's address as it is, for that song only. */
export function routesForLinks(rows: readonly OscLinkRow[], target: string): Omit<Mapping, 'id'>[] {
  return rows.filter((r) => r.status === 'ready' && r.lane && r.song).map((r) => ({
    src: `KEY·${r.lane!.name.trim() || r.lane!.id}`, curve: `kf:${r.lane!.id}`, color: r.lane!.color, target, addr: r.entry.address,
    kind: 'OSC' as const, on: true, addrAuto: false, songId: r.song!.id, ...(r.argType === 'i' ? { argType: 'i' as const, ...(r.ints ? { ints: r.ints } : {}) } : {}),
  }));
}
