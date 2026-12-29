import { beatToSeconds, gridBarBeatAt, gridBeatAt, secondsToBeat } from './tempoMap';
/**
 * ROUTING — mappings `{src, curve, color, target, addr, kind, on}` from any
 * source (analysis curves, realtime lanes, note lanes, keyframe tracks,
 * analysis bands) to OSC / MIDI / DMX targets, plus the OSC send loop.
 */
import { create } from 'zustand';
import { E, onActiveSong, trackLabel } from './state';
import { FPS } from './analysis';
import { snCurveVal } from './curves';
import { trackValueAt } from './keyframes';
import { laneMuted } from './kfGroups';
import { bandLevel01 } from './bands';
import { anLevel } from './drawAnalysis';
import { AN_DB } from './bands';
import { heardPosAt, now, useTransport } from './clock';
import { currentRtVals, rtGain, rtLive, rtNativeLive, RT_LANES, type RtKey } from './realtime';
import { analyzerLane, analyzerSlug, analyzerSources, analyzersLive, analyzerVal, EXT_PREFIX } from './analyzers';
import { DECK_PREFIX, deckRouteSources, deckSourceSlug, deckSourceVal, decksPlaying } from './deckWave';
import { DECK_ESS_PREFIX, deckEssRouteSources, deckEssSlug, deckEssVal } from './deckEssentia';
import { ESS_PREFIX, essLive, essRouteSources, essSourceSlug, essSourceVal } from './essentia';
import { isBlackout, setPanicHook, setStreamingHook } from './perform';
import { midiOutput } from './midi';
import { liveBandLevel01, liveRunning } from './live';
import { lyricPulse, songLyrics } from './lyrics';
import { markDirty } from './tick';
import { dirtySuppressed, markProjectDirty } from './projectStore';
import { destRateHz, useSettings, type OscDest, type Settings } from '@/settings/settings';
import { songAddressToken } from '@/settings/transportPresets';
import { useApp } from '@/store/app';   // read inside functions only: the store's module imports engine modules of its own
import { isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { noteRateSkip } from './machineHealth';
import { isSendableHost } from './oscHost';
import { withMirror } from './oscMirror';
import { mirrorOutgoingProvenance, noteOutgoing, type RouteProvenance } from './oscOutgoing';
import { sendOscBatch } from './oscSend';
import { compileRouteResponse, responseValue, validateRouteResponse, type CompiledRouteResponse, type RouteResponse } from './routeResponse';
import { runUndoTransaction } from './notes';
import { artnetFrames, artnetTarget, artnetUniverseCount, dmxLevel, sendDmxFrames, setDmxRouteInfo, type DmxFrame, type DmxRouteInfo } from './artnet';
import { compileGate, gateSourceProblem, isMidiNoteAddr, isValidatedGate, midiAddrChannel, ON_PREFIX, ON_SOURCES, parseMidiNoteAddr, pluginLaneKind, setPluginLaneKind, validateRouteGate, type CompiledGate, type GateCarries, type RouteGate } from './routeGate';
import { intShare, intText, wholeNumber, type RouteInts } from './routeInts';
import { gateViewOf, type GateClosedWhy } from './gateState';
import { routeOverrideOf } from './routeOverride';
import { midiNoteAddr, nextFreeNote, NOTE_DEFAULT_CH1, NOTE_DEFAULT_NOTE } from './noteOut';
import { heldMidiPort } from './backupGate';
import { engineNow, fillerLoopSec, fillerRunning } from './fillers';

export { ON_PREFIX, ON_SOURCES };

export type MapKind = 'OSC' | 'MIDI' | 'DMX';

/** OSC argument type of a route: 'f' = float32 (the default), 'i' = int32. */
export type OscArgType = 'f' | 'i';
/** An OSC number whose type tag the page chose (OscRouter's typedNumber): never left to whether the value is whole. */
export type RouteArg = { f: number } | { i: number };

export interface Mapping {
  id: string;
  /** source display name (e.g. AN·ENERGY) */
  src: string;
  /** source key (curve name, sn:i, kf:id, rt:k, an:id, kick, phase:beat / phase:bar) */
  curve: string;
  color: string;
  target: string;
  addr: string;
  kind: MapKind;
  on: boolean;
  /** address follows the `/strukture/<destination>/<source>` scheme (false once hand-edited) */
  addrAuto?: boolean;
  /**
   * the set-list song this route belongs to: it is sent only while that song is active and shown
   * in ROUTING only then. Unset / null = every song (the routes made before 0.17.35 are all like this).
   */
  songId?: string | null;
  /**
   * OSC routes: the type the value leaves as — the FLOAT / INT chip in ROUTING. Unset = 'f', so
   * every route made before the chip is a float route. INT rounds the 0–1 value to 0 or 1.
   */
  argType?: OscArgType;
  /** INT, LINKed to a LightAct whole number [0.71.0]: the control's own numbers, for this address only (`routeIntsOf`) */
  ints?: RouteInts;
  /** Frozen scalar processing for live outputs only. Absent/disabled is the original exact bypass. */
  response?: RouteResponse;
  /** BEAT GATES [0.42.0]: when the route opens and closes on the beat. Frozen; validated at load, in templates and by every writer. */
  gate?: RouteGate;
}

/** the kind as ROUTING's select and the menus name it [0.42.0] */
export type RouteKindChoice = 'OSC' | 'MIDI CC' | 'MIDI NOTE' | 'DMX';
/** A MIDI route addressed `MIDI NOTE n · ch c` (any address with the word NOTE) is a MIDI NOTE route; MapKind stays three kinds. */
export function routeKindChoice(m: Pick<Mapping, 'kind' | 'addr'>): RouteKindChoice {
  return m.kind === 'MIDI' ? (isMidiNoteAddr(m.addr) ? 'MIDI NOTE' : 'MIDI CC') : m.kind;
}

/** The OSC type a route sends: 'i' only when INT was chosen on its row, float otherwise. */
export function routeArgType(m: Pick<Mapping, 'argType'>): OscArgType {
  return m.argType === 'i' ? 'i' : 'f';
}

/**
 * A route value as a typed OSC argument. A bare JS number reaches the host through JSON, where an
 * exact 0 or 1 is an integer and left as OSC int32 — LightAct's float links drop those, so a
 * keyframe cut to 0 / 1 stuck at the last in-between value. FLOAT sends the value as it is, INT
 * sends it rounded (0–0.499 → 0, 0.5–1 → 1).
 */
export function routeArg(v: number, type: OscArgType = 'f', ints?: RouteInts): RouteArg {
  return type === 'i' ? { i: wholeNumber(v, ints) } : { f: v };
}

/** The numbers an INT route sends instead of 0 / 1, while it still goes to the address they were read for [0.71.0]. */
export function routeIntsOf(m: Pick<Mapping, 'kind' | 'argType' | 'ints' | 'addr'>): RouteInts | undefined {
  return m.kind === 'OSC' && m.argType === 'i' && m.ints?.addr === m.addr ? m.ints : undefined;
}

/** The number a typed argument carries. */
export function routeArgValue(a: RouteArg): number {
  return 'i' in a ? a.i : a.f;
}

export { RT_LANES };

export const DEFAULT_TARGETS = ['TouchDesigner', 'Unreal Engine', 'Notch', 'Disguise', 'Resolume Arena', 'LightAct', 'Lighting rig', 'MadMapper', 'Custom app'];

/** Short destination code for OSC addresses: TouchDesigner → TD, Unreal Engine → UE, Disguise → d3, else a slug of the name. */
export function targetSlug(target: string): string {
  const t = target.trim().toLowerCase();
  // whole words only: 'strukture_origin' must not become 'rig' because "origin" contains it [0.17.41]
  const known: [RegExp, string][] = [
    [/\btouch\s*designer\b|^td$/, 'TD'], [/\bunreal\b/, 'UE'], [/\bdisguise\b|^d3$/, 'd3'], [/\bresolume\b/, 'resolume'], [/\bnotch\b/, 'notch'],
    [/\blightact\b/, 'lightact'], [/\b(lighting|rig|grandma|eos|hog)\b/, 'rig'], [/\bmadmapper\b/, 'madmapper'],
  ];
  for (const [re, slug] of known) if (re.test(t)) return slug;
  // any other name — a destination you typed in Settings — is used as it is (lower-case, underscores):
  // 'strukture_origin' → strukture_origin, 'Custom app' → custom_app (it used to collapse to 'app')
  return t.replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'app';
}

/** Source slug: AN·BASS → an_bass, RT·energy → rt_energy, NOTE·Drums → note_drums, KEY·Track 1 → key_track_1, BAND·KICK → band_kick. */
export function sourceSlug(curve: string, src: string): string {
  const clean = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const dot = src.indexOf('·');
  const name = dot > 0 ? src.slice(dot + 1) : src;
  if (curve.startsWith(EXT_PREFIX)) return analyzerSlug(curve);
  if (curve.startsWith(DECK_PREFIX)) return deckSourceSlug(curve);
  if (curve.startsWith(ESS_PREFIX)) return essSourceSlug(curve);
  if (curve.startsWith(DECK_ESS_PREFIX)) return deckEssSlug(curve);
  if (curve.startsWith('rt:')) return 'rt_' + clean(curve.slice(3));
  if (curve.startsWith('sn:')) return 'note_' + clean(name);
  if (curve.startsWith('kf:')) return 'key_' + clean(name);
  if (curve.startsWith('an:')) return 'band_' + clean(name);
  if (curve.startsWith('lyric:')) return 'lyric_' + clean(curve.slice(6));
  if (curve.startsWith('phase:')) return 'phase_' + clean(curve.slice(6));
  if (curve.startsWith(ON_PREFIX)) return 'on_' + clean(curve.slice(3));
  return 'an_' + clean(name);
}

/** The song segment of a SONG route's address: the song's name token ('strata' for STRATA_TC_01150000), '' when the route is for every song. */
export function songSegment(songId: string | null | undefined): string {
  if (!songId) return '';
  const song = useApp.getState().songs.find((s) => s.id === songId);
  return song ? songAddressToken(song.name) : '';
}

/** An ALL LEVEL as typed (Settings › OSC & NETWORK, set_destination): one address level, '' = none; null = not a level. */
export function normalizeAllLevel(v: string): string | null {
  const t = v.trim().replace(/^\/+|\/+$/g, '').toLowerCase();
  return /^[a-z0-9_-]{0,32}$/.test(t) ? t : null;
}

/** The ALL LEVEL of the destination a route's target goes to (the one destFor picks), '' when it has none [0.31.0]. */
export function allLevelFor(target: string): string {
  // the default routes are addressed while this module loads, which can be before the settings store exists: no level then
  if (!useSettings) return '';
  const d = destFor(target);
  const dest = d ? useSettings.getState().set.dests.find((x) => x.on && x.name === d.name) : undefined;
  return normalizeAllLevel(dest?.allLevel ?? '') ?? '';
}

/**
 * Default OSC address for a route: `/strukture/<destination>/<source>`, and for a route pinned to a
 * song `/strukture/<destination>/<song>/<source>` [0.17.40], so the receiving patch keys one
 * listener per song. An every-song route to a destination with an ALL LEVEL gets that level where a
 * song route has its song, `/strukture/<destination>/<level>/<source>` [0.31.0]. A routed keyframe
 * lane that has its own address keeps it.
 */
export function autoAddress(m: Pick<Mapping, 'curve' | 'src' | 'target'> & { songId?: string | null }): string {
  if (m.curve.startsWith('kf:')) {
    const tr = E.kfTracks.find((x) => x.id === m.curve.slice(3));
    if (tr && tr.addr.trim().startsWith('/')) return tr.addr.trim();
  }
  const song = m.songId ? songSegment(m.songId) : allLevelFor(m.target);
  return `/strukture/${targetSlug(m.target)}${song ? `/${song}` : ''}/${sourceSlug(m.curve, m.src)}`;
}

/** Parse "Art-Net U1 · Ch 12" → { universe: 1, ch: 12 }. */
export function parseDmxAddr(addr: string): { universe: number; ch: number } | null {
  const m = /u\s*(\d+)\D+ch\s*(\d+)/i.exec(addr) || /ch\s*(\d+)/i.exec(addr);
  if (!m) return null;
  return m.length === 3 ? { universe: Number(m[1]), ch: Number(m[2]) } : { universe: 1, ch: Number(m[1]) };
}

/**
 * Automatic address for a route of the given kind:
 * OSC → /strukture/<destination>/<source>; MIDI → the next free CC (1–119,
 * skipping bank select 0/32) on the channel of its CC address, else channel 1;
 * DMX → the next free channel on U1, then U2 … up to the Settings universe
 * count (all taken: U1 · Ch 512).
 * `others` are the routes whose CC / channel are taken.
 */
export function autoAddressFor(m: Pick<Mapping, 'curve' | 'src' | 'target' | 'kind'> & { songId?: string | null; addr?: string }, others: Pick<Mapping, 'kind' | 'addr' | 'songId'>[] = [], universes = artnetUniverseCount(useSettings.getState().set)): string {
  if (m.kind === 'MIDI') {
    // a MIDI NOTE route stays one [0.42.0], parsed or not (X4): its own note while no route that plays with it plays it on its
    // channel, else the next free from 36 — on the channel it names, else 10. SONG routes of two songs never play together.
    if (m.addr && isMidiNoteAddr(m.addr)) {
      const own = parseMidiNoteAddr(m.addr);
      const ch0 = own?.ch ?? midiAddrChannel(m.addr) ?? NOTE_DEFAULT_CH1 - 1;
      const rivals = others.filter((o) => !o.songId || !m.songId || o.songId === m.songId);
      const free = !!own && !rivals.some((o) => o.kind === 'MIDI' && parseMidiNoteAddr(o.addr)?.ch === own.ch && parseMidiNoteAddr(o.addr)?.note === own.note);
      return midiNoteAddr(own && free ? own.note : nextFreeNote(rivals, ch0, NOTE_DEFAULT_NOTE), ch0 + 1);
    }
    const ch0 = (m.addr ? parseMidiAddr(m.addr)?.ch : undefined) ?? 0;
    return `MIDI CC ${nextFreeCc(others, ch0)} · ch ${ch0 + 1}`;
  }
  if (m.kind === 'DMX') {
    const used = new Set(others.filter((o) => o.kind === 'DMX').map((o) => { const p = parseDmxAddr(o.addr); return p ? `${p.universe}:${p.ch}` : null; }).filter((c): c is string => c != null));
    for (let u = 1; u <= universes; u++) {
      for (let ch = 1; ch <= 512; ch++) if (!used.has(`${u}:${ch}`)) return `Art-Net U${u} · Ch ${ch}`;
    }
    return 'Art-Net U1 · Ch 512';
  }
  return autoAddress(m);
}

/** Template planning has no active-song dependency: destination names and planned tracks are explicit. */
export function autoAddressForContext(m: Pick<Mapping, 'curve' | 'src' | 'target' | 'kind'> & { songId?: string | null }, context: { songName: string; tracks: readonly { id: string; addr: string }[]; sourceSlug?: string }, others: Pick<Mapping, 'kind' | 'addr' | 'songId'>[] = []): string {
  if (m.kind !== 'OSC') return autoAddressFor(m, others); // the MIDI/DMX branches are already pure
  if (m.curve.startsWith('kf:')) {
    const tr = context.tracks.find(t => t.id === m.curve.slice(3));
    if (tr?.addr.trim().startsWith('/')) return tr.addr.trim();
  }
  const song = m.songId ? songAddressToken(context.songName) : allLevelFor(m.target);
  // Analyzer aliases come from the captured context, never the current plugin registry.
  const slug = context.sourceSlug ?? (m.curve.startsWith(EXT_PREFIX)
    ? m.curve.slice(EXT_PREFIX.length).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
    : sourceSlug(m.curve, m.src));
  return `/strukture/${targetSlug(m.target)}${song ? `/${song}` : ''}/${slug}`;
}

let seq = 1;
/**
 * A route id none of `taken` carries. The counter restarts with the app while a project keeps its
 * saved ids, so 'map' + counter alone handed a route added today the id of one saved yesterday:
 * the two edited and removed together, and React (keyed by id) left ghost rows behind that no ✕
 * could remove [0.17.49]. Ids made in one batch stay distinct because the counter only grows.
 */
const mid = (taken: readonly Mapping[] = []): string => {
  let id = 'map' + seq++;
  while (taken.some((m) => m.id === id)) id = 'map' + seq++;
  return id;
};

/** Routes sharing an id (a project saved by 0.17.48 or earlier can): the later ones get fresh ids. */
export function uniqueRouteIds(list: Mapping[]): Mapping[] {
  const seen = new Set<string>();
  let changed = false;
  const out = list.map((m) => {
    if (!seen.has(m.id)) { seen.add(m.id); return m; }
    changed = true;
    let id = 'map' + seq++;
    while (seen.has(id) || list.some((x) => x.id === id)) id = 'map' + seq++;
    seen.add(id);
    return { ...m, id };
  });
  return changed ? out : list;
}

const auto = (m: Omit<Mapping, 'id' | 'addr' | 'addrAuto'>, taken: readonly Mapping[] = []): Mapping => ({ ...m, id: mid(taken), addr: autoAddress(m), addrAuto: true });

/** One example route a new project starts with: `auto` rows take the automatic address, the others carry `addr` as typed. */
export interface DefaultRouteRow { src: string; curve: string; color: string; target: string; kind: MapKind; on: boolean; auto: boolean; addr?: string }

/** The example routes of a new project, as data — DEFAULT_MAPPINGS builds them, SHOW CHECK tells them from the user's own [0.39.0]. */
export const DEFAULT_ROUTE_ROWS: readonly DefaultRouteRow[] = [
  { src: 'AN·DRUM ENERGY', curve: 'density', color: '#6ee7b7', target: 'TouchDesigner', kind: 'OSC', on: true, auto: true },
  { src: 'AN·BASS', curve: 'bass', color: '#ff8a3d', target: 'Unreal Engine', kind: 'OSC', on: true, auto: true },
  { src: 'AN·ENERGY', curve: 'energy', color: '#ff4d8f', target: 'Notch', kind: 'MIDI', on: true, auto: false, addr: 'MIDI CC 74 · ch 1' },
  { src: 'AN·BRIGHTNESS', curve: 'brightness', color: '#b48cff', target: 'Disguise', kind: 'OSC', on: true, auto: true },
  // off: since 0.30.0 a DMX route really broadcasts Art-Net — a new show must not put a kick on someone's universe 0:0:0
  { src: 'AN·KICK', curve: 'kick', color: '#ff5c33', target: 'Lighting rig', kind: 'DMX', on: false, auto: false, addr: 'Art-Net U1 · Ch 12' },
  { src: 'AN·HIGH', curve: 'high', color: '#7dd8ff', target: 'Resolume Arena', kind: 'OSC', on: false, auto: true },
];

export const DEFAULT_MAPPINGS = (): Mapping[] => DEFAULT_ROUTE_ROWS.map(({ auto: isAuto, addr, ...m }) => (isAuto
  ? auto(m)
  : { id: mid(), src: m.src, curve: m.curve, color: m.color, target: m.target, addr: addr ?? '', kind: m.kind, on: m.on, addrAuto: false }));

/**
 * A new project's example route as it shipped, still on (SHOW CHECK does not judge those): one of the rows that ship
 * on, untouched — same source, target and kind, its address as made (automatic, or the row's own), FLOAT, no RESPONSE.
 * The two rows that ship off never match: switched on, they are the user's.
 */
export function isFactoryRoute(m: Mapping): boolean {
  return m.on && !m.response?.enabled && !m.gate && routeArgType(m) === 'f' && DEFAULT_ROUTE_ROWS.some((r) => r.on && r.kind === m.kind && r.src === m.src && r.curve === m.curve && r.target === m.target && (r.auto ? m.addrAuto !== false : m.addr === r.addr));
}

/**
 * The DMX row DEFAULT_MAPPINGS carried switched on before 0.30.0, when a DMX route sent nothing: projects saved
 * since then carry it untouched. Loading switches that one off (engine/project), so it does not start broadcasting
 * Art-Net on its own; a DMX route anyone made or changed is left as it is.
 */
export function isLegacyDefaultDmxRoute(m: Pick<Mapping, 'kind' | 'src' | 'curve' | 'target' | 'addr'>): boolean {
  return m.kind === 'DMX' && m.src === 'AN·KICK' && m.curve === 'kick' && m.target === 'Lighting rig' && m.addr === 'Art-Net U1 · Ch 12';
}

interface RoutingState {
  mappings: Mapping[];
  rev: number;
}

export const useRouting = create<RoutingState>(() => ({ mappings: DEFAULT_MAPPINGS(), rev: 0 }));
const compiledResponses = new WeakMap<RouteResponse, CompiledRouteResponse | undefined>();
/** told after every change of the route list (restoreMappings: setMappings, undo, a reuse transaction, a template) [0.42.0] */
const routesChangedListeners = new Set<() => void>();
export function onRoutesChanged(fn: () => void): () => void {
  routesChangedListeners.add(fn);
  return () => { routesChangedListeners.delete(fn); };
}

export function bumpRouting(): void {
  useRouting.setState((s) => ({ rev: s.rev + 1 }));
  markDirty();
  markProjectDirty('project');
}

/** Transaction restoration: prepare responses and gates and replace rows, leaving notification/dirty work to the owner. */
export function restoreMappings(m: Mapping[]): void {
  // Validate every candidate first: a bad response or GATE cannot leave a partially replaced route list.
  const next = m.map(row => {
    let out = row;
    if (out.response && !compiledResponses.has(out.response)) {
      const parsed = validateRouteResponse(out.response);
      if (!parsed.ok) throw new Error(parsed.error);
      compiledResponses.set(parsed.response, compileRouteResponse(parsed.response));
      out = { ...out, response: parsed.response };
    }
    // a GATE validateRouteGate made passes as it is (frozen, and the compile cache keeps it); any other is validated
    if (out.gate !== undefined && !isValidatedGate(out.gate)) {
      const parsed = validateRouteGate(out.gate);
      if (!parsed.ok) throw new Error(parsed.error);
      out = { ...out, gate: parsed.gate };
    }
    return out;
  });
  useRouting.setState({ mappings: uniqueRouteIds(next) });
  for (const fn of routesChangedListeners) { try { fn(); } catch { /* a listener never blocks the change */ } }
}

export function setMappings(m: Mapping[]): void {
  restoreMappings(m);
  bumpRouting();
}

/** Shared live output preview and sender path; blackout always wins over nonzero response MIN/inversion. */
export function routeOutputValue(m: Pick<Mapping, 'response'>, input: number, blackout = false): number {
  return blackout ? 0 : responseValue(input, m.response ? compiledResponses.get(m.response) : undefined);
}

/** APPLY/CANCEL editors only call this on APPLY. Other route fields remain outside this undo scope. */
export function setRouteResponse(id: string, value: unknown): { changed: boolean; error?: string } {
  const row = mappings().find(m => m.id === id);
  if (!row) return { changed: false, error: 'Route no longer exists' };
  const parsed = value == null ? null : validateRouteResponse(value);
  if (parsed && !parsed.ok) return { changed: false, error: parsed.error };
  const response = parsed?.ok ? parsed.response : undefined;
  if (JSON.stringify(row.response) === JSON.stringify(response)) return { changed: false };
  const capture = () => {
    const current = mappings().find(m => m.id === id);
    return { exists: !!current, response: current?.response ? JSON.parse(JSON.stringify(current.response)) as RouteResponse : undefined };
  };
  const write = (next?: RouteResponse) => setMappings(mappings().map(m => {
    if (m.id !== id) return m;
    const copy = { ...m };
    if (next) copy.response = next; else delete copy.response;
    return copy;
  }));
  const result = runUndoTransaction({ label: 'route response', songIds: row.songId ? [row.songId] : [], capture,
    signature: () => JSON.stringify(capture()), restore: snapshot => { write(snapshot.response); }, apply: () => { write(response); } });
  if (result.changed) log('info', 'routing', `${row.src} · RESPONSE ${response?.enabled ? 'applied' : response ? 'disabled' : 'removed'}`);
  return result;
}

/** APPLY in the GATE editor, set_route: validate, refuse a source problem on an enabled gate, one undo step, LOG [0.42.0]. */
export function setRouteGate(id: string, value: unknown | null, by?: 'mcp'): { changed: boolean; error?: string } {
  const row = mappings().find(m => m.id === id);
  if (!row) return { changed: false, error: 'Route no longer exists' };
  const parsed = value == null ? null : validateRouteGate(value);
  if (parsed && !parsed.ok) return { changed: false, error: parsed.error };
  const gate = parsed?.ok ? parsed.gate : undefined;
  if (gate?.enabled) { const problem = gateSourceProblem(gate, row); if (problem) return { changed: false, error: problem }; }
  if (JSON.stringify(row.gate) === JSON.stringify(gate)) return { changed: false };
  const capture = () => {
    const current = mappings().find(m => m.id === id);
    return { exists: !!current, gate: current?.gate };
  };
  const write = (next?: RouteGate) => setMappings(mappings().map(m => {
    if (m.id !== id) return m;
    const copy = { ...m };
    if (next) copy.gate = next; else delete copy.gate;
    return copy;
  }));
  const result = runUndoTransaction({ label: 'route gate', songIds: row.songId ? [row.songId] : [], capture,
    signature: () => JSON.stringify(capture()), restore: snapshot => { write(snapshot.gate); }, apply: () => { write(gate); } });
  if (result.changed) {
    const cur = mappings().find(m => m.id === id);
    const cg = cur ? compiledGateOf(cur) : null;
    const mcp = by === 'mcp' ? ' (mcp)' : '';
    if (gate?.enabled) log('info', 'routing', `${row.src} · GATE applied — ${cg?.label ?? ''}${mcp}`);
    else if (gate) log('info', 'routing', `${row.src} · GATE disabled — it plays ${cg ? `its own: ${cg.label}` : 'ungated'}${mcp}`);
    else log('info', 'routing', cg ? `${row.src} · GATE back to its own — ${cg.label}${mcp}` : `${row.src} · GATE removed${mcp}`);
  }
  return result;
}

// ---------- the shared value function [0.42.0] ----------

/** compiled gates: by the route's own RouteGate (frozen), else one table for the gates routes play without one */
const compiledByGate = new WeakMap<RouteGate, Map<string, CompiledGate | null>>();
const compiledNoGate = new Map<string, CompiledGate | null>();
/**
 * The GATE a route plays (its own enabled one, an ON· source's or a MIDI NOTE route's own), compiled; null = ungated.
 * Every 0.41 route takes the fast path: three field tests, nothing allocated.
 */
export function compiledGateOf(m: Mapping): CompiledGate | null {
  if (!m.gate && !m.curve.startsWith(ON_PREFIX) && !(m.kind === 'MIDI' && isMidiNoteAddr(m.addr))) return null;
  const key = `${m.curve}|${m.kind}|${isMidiNoteAddr(m.addr) ? m.addr : ''}|${m.src}${m.curve.startsWith(EXT_PREFIX) ? `|${pluginLaneKind(m.curve)}` : ''}`;
  let cache = m.gate ? compiledByGate.get(m.gate) : compiledNoGate;
  if (!cache) { cache = new Map(); compiledByGate.set(m.gate!, cache); }
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  if (cache.size >= 512) cache.clear();
  const c = compileGate(m);
  cache.set(key, c);
  return c;
}

export interface RouteLive {
  /** the source at t; ON· sources read 1 while their gate is open, else 0; null = off, out of scope, or the source is gone */
  input: number | null;
  /** RESPONSE(input) */
  shaped: number | null;
  gate: { open: boolean; why: GateClosedWhy | null; carries: GateCarries; label: string; implicit: boolean } | null;
  /** after GATE and INT, before OVERRIDE and BLACKOUT — what a double-click overrides with (N8) */
  beforeOverride: number | null;
  override: number | null;
  blackout: boolean;
  /** what the route carries now; null = it sends nothing */
  value: number | null;
  /** false: EDGES and MIDI NOTE routes — the edge engine sends them, the regular send skips them */
  inStream: boolean;
  /** [0.49.0] its source is a KEYFRAMES lane in a MUTEd group: it sends nothing (input null), as a missing source does */
  muted: boolean;
}

/**
 * What a route carries at t (D4): routeVal → RESPONSE → GATE (closed = exactly 0) → INT → OVERRIDE → BLACKOUT. The one
 * value the sender, the row's meter and get_route_values read (C1). The gate's state is the edge engine's (gateViews):
 * a gated route the engine has not opened reads closed.
 */
export function routeLive(m: Mapping, t: number, fi: number, blackout = isBlackout(), songId: string | null = E.songId): RouteLive {
  if (!m.on || !routeActive(m, songId)) return { input: null, shaped: null, gate: null, beforeOverride: null, override: null, blackout, value: null, inStream: false, muted: false };
  const ov = routeOverrideOf(m.id);
  // a MUTEd KEYFRAMES group's lane [0.49.0] reads as no source: nothing is sent, the receiver keeps its last value
  const muted = routeSourceMuted(m.curve);
  const missing = routeSourceMissing(m.curve) || muted;
  const cg = compiledGateOf(m);
  const view = cg ? gateViewOf(m.id) : null;          // null = the engine has not seen it = closed
  const open = !!view?.open;
  const input: number | null = missing ? null : m.curve.startsWith(ON_PREFIX) ? (open ? 1 : 0) : routeVal(m.curve, t, fi);
  const shaped = input === null ? null : responseValue(input, m.response ? compiledResponses.get(m.response) : undefined);
  let v = shaped;
  let gate: RouteLive['gate'] = null;
  if (cg) {
    gate = { open, why: open ? null : view?.why ?? (cg.trigger ? 'between' : 'no-trigger'), carries: cg.carries, label: cg.label, implicit: cg.implicit };
    if (v !== null) v = !open ? 0 : cg.carry === 'live' && cg.carries !== 'edges' && cg.carries !== 'notes' ? v : (view!.value ?? 0);
  }
  const int = m.kind === 'OSC' && routeArgType(m) === 'i';
  const ints = int ? routeIntsOf(m) : undefined;
  if (v !== null && int) v = intShare(v, ints);
  const beforeOverride = v;
  if (ov !== null) v = int ? intShare(ov, ints) : ov;     // an override applies with the source MISSING too (D9)
  if (blackout && v !== null) v = 0;                  // BLACKOUT wins over everything
  const note = m.kind === 'MIDI' && isMidiNoteAddr(m.addr);
  const inStream = !note && (!cg || cg.carries === 'stream' || cg.carries === 'level');
  return { input, shaped, gate, beforeOverride, override: ov, blackout, value: v, inStream, muted };
}

/** the GATE-relevant fields of a route in one string: a change closes its open gate where it opened (memoised per row object) */
const gateSigs = new WeakMap<Mapping, string>();
export function routeGateSig(m: Mapping): string {
  let s = gateSigs.get(m);
  if (s === undefined) { s = `${m.kind}|${m.addr}|${m.target}|${m.curve}|${m.songId ?? ''}|${routeArgType(m)}|${JSON.stringify(routeIntsOf(m) ?? null)}|${JSON.stringify(m.gate ?? null)}`; gateSigs.set(m, s); }
  return s;
}

export function mappings(): Mapping[] {
  return useRouting.getState().mappings;
}

/** True for a route that plays in the current set-list context: for every song, or for the active one. */
export function routeActive(m: Pick<Mapping, 'songId'>, songId: string | null = E.songId): boolean {
  return !m.songId || m.songId === songId;
}

/** The routes that send right now — every-song routes plus the active song's own. */
export function activeMappings(songId: string | null = E.songId): Mapping[] {
  return mappings().filter((m) => routeActive(m, songId));
}

/** Routes hidden because they belong to other songs (ROUTING's footer). */
export function otherSongRouteCount(songId: string | null = E.songId): number {
  return mappings().filter((m) => !routeActive(m, songId)).length;
}

export type RouteScope = 'song' | 'all' | 'unset';

/**
 * 'song' = pinned to one set-list song; 'all' = every song by the user's choice (the ALL chip);
 * 'unset' = no choice yet (routes from before 0.17.35, a new project's defaults, a route added
 * with no song loaded) — an unset route pins itself to the next song that becomes active [0.17.36].
 */
export function routeScope(m: Pick<Mapping, 'songId'>): RouteScope {
  return m.songId ? 'song' : m.songId === null ? 'all' : 'unset';
}

/**
 * The scope chip on a route: SONG pins it to the active song, ALL frees it for every song. An
 * automatic address follows — the song segment comes and goes with the chip; a typed address stays.
 */
export function setRouteScope(id: string, songId: string | null): void {
  const all = mappings();
  const m = all.find((x) => x.id === id);
  if (!m) return;
  const next = scopedRoute(m, songId, all.filter((o) => o.id !== id));
  setMappings(all.map((x) => (x.id === id ? next : x)));
  log('info', 'routing', songId ? `${m.src} → ${next.addr} · this song only` : `${m.src} → ${next.addr} · every song`);
}

/** The chip's change to one route: pinned to a song, or (null) every song; `others` = the routes beside it. */
function scopedRoute(m: Mapping, songId: string | null, others: Mapping[]): Mapping {
  const next: Mapping = { ...m, songId: songId || null };
  if (next.addrAuto !== false) next.addr = autoAddressFor(next, others);
  return next;
}

/** The FLOAT / INT chip on an OSC route: the type its value leaves as, saved with the route. */
export function setRouteArgType(id: string, type: OscArgType): void {
  const all = mappings();
  const m = all.find((x) => x.id === id);
  if (!m || routeArgType(m) === type) return;
  setMappings(all.map((x) => (x.id === id ? { ...x, argType: type } : x)));
  log('info', 'routing', `${m.src} → ${m.addr} · sent as ${type === 'i' ? `OSC int32 (${routeIntsOf({ ...m, argType: 'i' }) ? intText(m.ints) : 'rounded to 0 / 1'})` : 'OSC float32'}`);
}

/**
 * Routes with no scope yet pin to the song that becomes active, so a show sends each song its own
 * routes by default; the ALL chip is the user's way to share one. Returns how many were pinned.
 */
export function pinUnsetRoutes(songId: string | null): number {
  if (!songId) return 0;
  const cur = mappings();
  const n = cur.filter((m) => m.songId === undefined).length;
  if (!n) return 0;
  setMappings(cur.map((m) => (m.songId === undefined ? { ...m, songId } : m)));
  // the first activation of a loaded project runs while dirty marks are suppressed, so the pin was
  // never saved and repeated at every launch, to whichever song came up first [0.17.49]
  if (dirtySuppressed()) pinnedWhileLoading = true;
  log('info', 'routing', `${n} route${n === 1 ? '' : 's'} pinned to the active song — the ALL chip in ROUTING frees a route for every song`);
  return n;
}
let pinnedWhileLoading = false;
/** project.ts, once a load is through: a pin made during the load is a change worth saving. */
export function flushLoadPins(): void {
  if (!pinnedWhileLoading) return;
  pinnedWhileLoading = false;
  markProjectDirty('project');
}
onActiveSong((id) => { pinUnsetRoutes(id); });

export interface RouteSource { v: string; name: string; color: string; group: string }

/** Every routable source, grouped like the prototype's picker. */
export function routeSources(): RouteSource[] {
  const out: RouteSource[] = [];
  const an: [string, string, string][] = [['energy', 'ENERGY', '#ff4d8f'], ['low', 'LOW', '#ff5c33'], ['bass', 'BASS', '#ff8a3d'], ['mid', 'MID', '#ffc94d'], ['high', 'HIGH', '#7dd8ff'], ['brightness', 'BRIGHTNESS', '#b48cff'], ['density', 'DRUM ENERGY', '#6ee7b7'], ['vocal', 'VOCAL', '#e8a94e'], ['kick', 'KICK', '#ff5c33']];
  // analysis curves read 0 until a song plays; they stay routable with an empty set list
  for (const [v, name, color] of an) out.push({ v, name: 'AN·' + name, color, group: 'analysis' });
  RT_LANES.forEach(([k, color]) => out.push({ v: 'rt:' + k, name: 'RT·' + k, color, group: 'realtime live' }));
  // external analyzer plugins (Settings › PLUGINS): one group per plugin, listed only while it is on
  out.push(...analyzerSources());
  E.lanes.forEach((l, i) => out.push({ v: 'sn:' + i, name: 'NOTE·' + l.name, color: l.color, group: 'notes' }));
  E.kfTracks.forEach((tr, i) => out.push({ v: 'kf:' + tr.id, name: 'KEY·' + trackLabel(tr, i), color: tr.color, group: 'keyframes' }));
  // bands follow the song's spectrogram, or the live input while LIVE ANALYSIS runs
  E.bands.forEach((b) => out.push({ v: 'an:' + b.id, name: 'BAND·' + b.name, color: b.color, group: 'bands live analysis' }));
  // LYRICS: a pulse on every sung word (once the vocal stem has been transcribed)
  if (songLyrics()) out.push({ v: 'lyric:word', name: 'LYRIC·WORD', color: '#e8a94e', group: 'lyrics' });
  // TRANSPORT: where the playhead is in the beat and in the bar, a 0–1 ramp on the song's BPM / BEAT GRID (4/4)
  out.push({ v: 'phase:beat', name: 'PHASE·BEAT', color: '#6ee7b7', group: 'transport phase' }, { v: 'phase:bar', name: 'PHASE·BAR', color: '#ffc94d', group: 'transport phase' });
  // BEAT GATES [0.42.0]: a GATE opening on each beat, bar, phrase (8 bars from bar 1) and section start of the song's grid
  out.push(...ON_SOURCES.map(({ v, name, color, group }) => ({ v, name, color, group })));
  // DECK SYNC: the decks' waveforms at their playheads - the followed deck's, and each deck's on the network [0.34.2]
  out.push(...deckRouteSources());
  // ESSENTIA: Essentia's features of the capture (LISTEN), else of the active song at the playhead
  out.push(...essRouteSources());
  // ESSENTIA on the decks: each deck's set-list song as Essentia analysed it, at that deck's playhead [0.35.1]
  out.push(...deckEssRouteSources());
  return out;
}

export function kickPulse(t: number): number {
  const A = E.A;
  if (!A) return 0;
  let v = 0;
  for (const e of A.events.KICK) { if (t >= e.t && t < e.t + 0.35) v = Math.max(v, (1 - (t - e.t) / 0.35) * e.intensity); if (e.t > t) break; }
  return v;
}

/**
 * Value 0–1 of a route source at time t (frame index fi). Realtime lanes and
 * live bands do not need a loaded song — capture / LIVE ANALYSIS drive them
 * with an empty set list; song-bound sources read 0 until a song is active.
 */
export function routeVal(key: string, t: number, fi: number): number {
  if (!key) return 0;
  // the ON· sources carry no level of their own: routeLive gives them 1 while their GATE is open [0.42.0]
  if (key.startsWith(ON_PREFIX)) return 0;
  // plugin lanes live on the page clock: fresh levels, decaying hits, beat ticks; 0 when the plugin is off or silent
  if (key.startsWith(EXT_PREFIX)) return analyzerVal(key);
  // the decks' waveforms live on DECK SYNC's clock, not the song's: read whether or not a song plays
  if (key.startsWith(DECK_PREFIX)) return deckSourceVal(key);
  // ESSENTIA: live while LISTEN hears the capture, else the song's curves at t (0 until it is analysed)
  if (key.startsWith(ESS_PREFIX)) return essSourceVal(key, t);
  // ESSENTIA per deck: DECK SYNC's clock, like the waveforms
  if (key.startsWith(DECK_ESS_PREFIX)) return deckEssVal(key);
  if (key.startsWith('rt:')) {
    // live lanes: native capture when running, else the song analysis while playing
    const v = currentRtVals(fi)[key.slice(3) as RtKey];
    return v == null ? 0 : v;
  }
  if (key.startsWith('an:')) {
    const b = E.bands.find((x) => x.id === key.slice(3));
    if (!b) return 0;
    // LIVE ANALYSIS running: bands follow the live input instead of the song
    if (liveRunning()) { const v = liveBandLevel01(b); const thr01 = (b.thr + AN_DB) / AN_DB; return v < thr01 ? 0 : Math.max(0, Math.min(1, (v - thr01) / Math.max(6 / AN_DB, 1 - thr01))); }
    if (!b.curve || !E.A) return 0;
    const lv = anLevel(b, t);
    return lv < b.thr ? 0 : Math.max(0, Math.min(1, (lv - b.thr) / Math.max(6, -b.thr)));
  }
  if (key === 'lyric:word') return lyricPulse(t);
  const A = E.A;
  if (!A) return 0;
  const C = A.C;
  if (key === 'kick') return kickPulse(t);
  // the BAR / BEAT readout's own phase (tick.ts): 0 on the beat (on beat 1 of the bar), rising to 1 just before the next
  // a bar starts on a downbeat (gridBarBeatAt) [0.31.0]; a beat on any beat line
  if (key === 'phase:beat' || key === 'phase:bar') { const p = key === 'phase:bar' ? 4 : 1; const b = key === 'phase:bar' ? gridBarBeatAt(A, t) : gridBeatAt(A, t); return (((b % p) + p) % p) / p; }
  if (key.startsWith('sn:')) {
    const lane = +key.slice(3);
    let v = 0;
    for (const nn of E.notes) {
      if (nn.lane !== lane) continue;
      const s0 = beatToSeconds(A, nn.start), s1 = beatToSeconds(A, nn.start + nn.dur);
      // Tempo-map round trips can put an exact note edge a few ulps past t.
      if (t + 1e-9 >= s0 && t + 1e-9 < s1) v = Math.max(v, snCurveVal(nn.curve, (t - s0) / Math.max(0.001, s1 - s0), nn) * nn.velocity);
    }
    return v;
  }
  if (key.startsWith('kf:')) { const tr = E.kfTracks.find((x) => x.id === key.slice(3)); return tr ? trackValueAt(tr, t) : 0; }
  const c = C[key as keyof typeof C];
  return c ? c[Math.min(c.length - 1, fi)] : 0;
}

/**
 * True when a route's source names something that is no longer there: a keyframe lane that was
 * deleted (or belongs to another song), a notes lane past the end of the list, a band that was
 * removed. Such a route sends NOTHING — it used to read 0 and keep sending it, so deleting a lane
 * pushed zeros into whatever the route drove. Sources that exist and are merely silent (an
 * analysis curve with no song, a plugin that is off) still send their 0.
 */
export function routeSourceMissing(key: string): boolean {
  if (key.startsWith('kf:')) return !E.kfTracks.some((x) => x.id === key.slice(3));
  if (key.startsWith('sn:')) { const i = +key.slice(3); return !(i >= 0 && i < E.lanes.length); }
  if (key.startsWith('an:')) return !E.bands.some((x) => x.id === key.slice(3));
  return false;
}

/**
 * True when a route's source is a KEYFRAMES lane of the active song that sits in a MUTEd group [0.49.0] (kfGroups.ts):
 * such a route sends nothing — as a missing source — until the group is unmuted. An OVERRIDE still applies.
 */
export function routeSourceMuted(key: string): boolean {
  return key.startsWith('kf:') && E.kfGroups.length > 0 && laneMuted(key.slice(3));
}

/** The routes reading a source, on or off, of any song (a lane about to be deleted asks). */
export function routesReading(key: string): Mapping[] {
  return mappings().filter((m) => m.curve === key);
}

/**
 * Said in the LOG when lanes that routes read are deleted: those routes stay (undo brings the lane
 * back with its id, and they work again), send nothing meanwhile, and show MISSING in ROUTING.
 */
export function warnRoutesLosingSource(keys: string[]): number {
  const hit = mappings().filter((m) => keys.includes(m.curve));
  if (!hit.length) return 0;
  const live = hit.filter((m) => m.on).length;
  log('warn', 'routing', `${hit.length} route${hit.length === 1 ? '' : 's'} read${hit.length === 1 ? 's' : ''} what was just deleted (${hit.slice(0, 3).map((m) => m.addr).join(', ')}${hit.length > 3 ? ', …' : ''}) — ${live ? `${live} switched on: ` : ''}nothing is sent on them until they get a source · ROUTING marks them MISSING; the picker there can keep the address`);
  return hit.length;
}

export function frameIndex(t: number): number {
  const A = E.A;
  return A ? Math.min(A.C.energy.length - 1, Math.round(t * FPS)) : 0;
}

/** + ROUTE aims at the first enabled destination in Settings › OSC & NETWORK (by its name), else the TouchDesigner preset. */
export function defaultTarget(): string {
  const d = useSettings.getState().set.dests.find((x) => x.on && x.name.trim());
  return d ? d.name.trim() : 'TouchDesigner';
}

/** What a new route is made with in place of + ROUTE's defaults (add_route over MCP); every field is optional. */
export interface NewRoute {
  source?: Pick<RouteSource, 'v' | 'name' | 'color'>;
  target?: string;
  /** a typed address: it stops following the source, as one typed on the row does */
  addr?: string;
  on?: boolean;
  argType?: OscArgType;
  response?: RouteResponse;
  /** an every-song route: what the row's ALL chip makes of it */
  all?: boolean;
  /** who made it, at the end of the LOG line ('mcp') */
  by?: string;
  /** default 'OSC'; the address is that kind's automatic one unless addr is given [0.42.0] */
  kind?: RouteKindChoice;
  /** MIDI NOTE: the note 0–127 (default the next free from 36) and channel 1–16 (default 10); given → addrAuto false */
  note?: number;
  channel?: number;
  gate?: RouteGate;
}

/** + ROUTE: a new OSC route for the active song (the chip on its row makes it an every-song route); NewRoute.kind makes the others. */
export function addMapping(songId: string | null = E.songId, spec: NewRoute = {}): Mapping {
  const src = spec.source ?? { v: 'energy', name: 'AN·ENERGY', color: '#ff4d8f' };
  const taken = mappings();
  let m = auto({ src: src.name, curve: src.v, color: src.color, target: spec.target ?? defaultTarget(), kind: 'OSC', on: spec.on ?? true, songId: songId || undefined }, taken);
  if (spec.kind === 'MIDI CC') Object.assign(m, { kind: 'MIDI', addr: autoAddressFor({ ...m, addr: undefined, kind: 'MIDI' }, taken) });
  else if (spec.kind === 'DMX') Object.assign(m, { kind: 'DMX', addr: autoAddressFor({ ...m, kind: 'DMX' }, taken) });
  else if (spec.kind === 'MIDI NOTE') {
    const ch1 = spec.channel ?? NOTE_DEFAULT_CH1;
    Object.assign(m, { kind: 'MIDI', addr: midiNoteAddr(spec.note ?? nextFreeNote(taken, ch1 - 1, NOTE_DEFAULT_NOTE), ch1), addrAuto: spec.note === undefined && spec.channel === undefined });
  }
  if (spec.argType === 'i') m.argType = 'i';
  if (spec.response) m.response = spec.response;
  if (spec.gate) m.gate = spec.gate;
  if (spec.addr !== undefined) Object.assign(m, { addr: spec.addr, addrAuto: false });
  if (spec.all) m = scopedRoute(m, null, taken);
  setMappings([...taken, m]);
  // (the row as stored: a GATE given unvalidated comes back as the validated copy)
  m = mappings().find((x) => x.id === m.id) ?? m;
  log('info', 'routing', `route added · ${m.src} → ${m.addr}${m.songId ? ' · this song only' : m.songId === null ? ' · every song' : ''}${spec.by ? ` (${spec.by})` : ''}`);
  return m;
}

/** A route with a given address (the Resolume panel's → ROUTE); the source is picked in ROUTING afterwards. */
export function addMappingTo(target: string, addr: string, songId: string | null = E.songId): Mapping {
  const m: Mapping = { id: mid(mappings()), src: 'AN·ENERGY', curve: 'energy', color: '#ff4d8f', target, addr, kind: 'OSC', on: true, addrAuto: false, songId: songId || undefined };
  setMappings([...mappings(), m]);
  log('info', 'routing', `route added · ${m.src} → ${addr} (${target})${songId ? ' · this song only' : ''} — pick its source in ROUTING`);
  return m;
}

/** Several finished routes at once (OSC COMMANDS › LIGHTACT PROJECT › LINK): ids given here, one change of the list. */
export function addRoutes(list: readonly Omit<Mapping, 'id'>[]): Mapping[] {
  if (!list.length) return [];
  const all = [...mappings()];
  const made: Mapping[] = [];
  for (const r of list) { const m: Mapping = { ...r, id: mid(all) }; all.push(m); made.push(m); }
  setMappings(all);
  log('info', 'routing', `${made.length} route${made.length === 1 ? '' : 's'} added · ${made.slice(0, 3).map((m) => `${m.src} → ${m.addr}`).join(' · ')}${made.length > 3 ? ' …' : ''}`);
  return made;
}

/** the most copies one DUPLICATE makes — a full universe of single-channel fixtures */
export const MAX_ROUTE_COPIES = 512;

/** `Art-Net U<u> · Ch <ch>` of an absolute channel (0 = U1 · Ch 1): past Ch 512 the count rolls into the next universe. */
function dmxAddrAt(abs: number): string {
  return `Art-Net U${Math.floor(abs / 512) + 1} · Ch ${(abs % 512) + 1}`;
}

/**
 * What DUPLICATE would make of a route, before it makes it (the editor's preview, the copies themselves).
 * DMX: copy k lands `step × k` channels after the original — a fixture footprint, so ×11 every 4 channels from
 * Ch 1 patches the dimmers of eleven more 4-channel fixtures at 5, 9 … 45 — rolling into the next universe past
 * 512; `clashes` counts copies on a channel another DMX route already uses (the higher level wins there), `beyond`
 * those on a universe above Settings › ART-NET DMX OUT (not sent until Universes is raised). MIDI: the next free
 * CCs, or notes, on its channel. OSC: the same address — the copy is the start of a route to another target or from
 * another source.
 */
export function duplicatePlan(m: Mapping, copies: number, step = 1, all: readonly Mapping[] = mappings(), universes = artnetUniverseCount(useSettings.getState().set)): { addrs: string[]; clashes: number; beyond: number } {
  const n = Math.max(1, Math.min(MAX_ROUTE_COPIES, Math.round(copies) || 1));
  const others = all.filter((o) => o.id !== m.id);
  if (m.kind === 'DMX') {
    const slot = dmxSlot(m.addr);
    if (!slot) {
      // no channel to count from: the next free channels, as + ROUTE would pick them
      const addrs: string[] = [];
      for (let k = 0; k < n; k++) addrs.push(autoAddressFor(m, [...all, ...addrs.map((addr) => ({ kind: 'DMX' as const, addr }))], universes));
      return { addrs, clashes: 0, beyond: 0 };
    }
    const s = Math.max(1, Math.min(512, Math.round(step) || 1));
    const base = (slot.universe - 1) * 512 + (slot.ch - 1);
    const used = new Set(others.filter((o) => o.kind === 'DMX').map((o) => dmxSlot(o.addr)).filter((p): p is { universe: number; ch: number } => !!p).map((p) => (p.universe - 1) * 512 + (p.ch - 1)));
    const abs = Array.from({ length: n }, (_, k) => base + s * (k + 1));
    return { addrs: abs.map(dmxAddrAt), clashes: abs.filter((a) => used.has(a)).length, beyond: abs.filter((a) => Math.floor(a / 512) + 1 > universes).length };
  }
  if (m.kind === 'MIDI') {
    const addrs: string[] = [];
    // MIDI NOTE: the next free notes on its channel from the one after its own (X19) — the original's note is taken; a NOTE
    // address that does not parse takes them as ↺ would, from 36 (autoAddressFor)
    const own = parseMidiNoteAddr(m.addr);
    for (let k = 0; k < n; k++) {
      const taken = [...all, ...addrs.map((addr) => ({ kind: 'MIDI' as const, addr }))];
      addrs.push(own ? midiNoteAddr(nextFreeNote(taken, own.ch, Math.min(127, own.note + 1)), own.ch + 1) : autoAddressFor(m, taken));
    }
    return { addrs, clashes: 0, beyond: 0 };
  }
  return { addrs: new Array<string>(n).fill(m.addr), clashes: 0, beyond: 0 };
}

/**
 * ⧉ DUPLICATE on a ROUTING row: `copies` copies of the route — same source, target, kind, scope, response
 * and type, switched on as the original is — right after it, at the addresses duplicatePlan gives. An OSC
 * copy keeps following the scheme when the original did; DMX and MIDI copies hold the address they got.
 */
export function duplicateRoute(id: string, copies = 1, step = 1, by?: string): Mapping[] {
  const all = mappings();
  const at = all.findIndex((x) => x.id === id);
  if (at < 0) return [];
  const m = all[at];
  const plan = duplicatePlan(m, copies, step, all);
  const taken = [...all];
  const made = plan.addrs.map((addr) => {
    const copy: Mapping = { ...m, id: mid(taken), addr, addrAuto: m.kind === 'OSC' ? m.addrAuto : false };
    if (m.response) copy.response = JSON.parse(JSON.stringify(m.response)) as RouteResponse;
    if (m.gate) copy.gate = m.gate;                       // frozen: the copies share it (an OVERRIDE is never copied)
    taken.push(copy);
    return copy;
  });
  setMappings([...all.slice(0, at + 1), ...made, ...all.slice(at + 1)]);
  const span = made.length === 1 ? made[0].addr : `${made[0].addr} … ${made[made.length - 1].addr}`;
  const universes = artnetUniverseCount(useSettings.getState().set);
  const warn = [plan.clashes ? `${plan.clashes} on a channel already routed` : '', plan.beyond ? `${plan.beyond} beyond the ${universes} universe${universes === 1 ? '' : 's'} sent (raise Universes in Settings)` : ''].filter(Boolean).join(' · ');
  log(warn ? 'warn' : 'info', 'routing', `route duplicated · ${m.src} ×${made.length} → ${span}${warn ? ` · ${warn}` : ''}${by ? ` (${by})` : ''}`);
  return made;
}

export function addResolume(): void {
  const rz: Omit<Mapping, 'id'>[] = [
    { src: 'ENERGY', curve: 'energy', color: '#ff4d8f', target: 'Resolume Arena', addr: '/composition/master', kind: 'OSC', on: true },
    { src: 'KICK', curve: 'kick', color: '#ff5c33', target: 'Resolume Arena', addr: '/composition/layers/1/video/opacity', kind: 'OSC', on: true },
    { src: 'BASS', curve: 'bass', color: '#ff8a3d', target: 'Resolume Arena', addr: '/composition/layers/2/video/transform/scale', kind: 'OSC', on: true },
    { src: 'BRIGHTNESS', curve: 'brightness', color: '#b48cff', target: 'Resolume Arena', addr: '/composition/video/effects/exposure/opacity', kind: 'OSC', on: true },
    { src: 'HIGH', curve: 'high', color: '#7dd8ff', target: 'Resolume Arena', addr: '/composition/layers/3/video/effects/strobe/rate', kind: 'OSC', on: true },
  ];
  const cur = mappings();
  // pinned to the active song like + ROUTE; unpinned ones were re-pinned at every launch [0.17.49]
  const songId = E.songId || undefined;
  const add = rz.filter((m) => !cur.some((x) => x.addr === m.addr)).map((m) => ({ ...m, id: mid(cur), songId }));
  if (add.length) setMappings([...cur, ...add]);
  log('info', 'routing', `Resolume routes added · ${add.length}`);
}

/**
 * Patch a route. A hand-typed address pins it; changing the source, target or
 * kind of a route whose address is still automatic regenerates
 * `/strukture/<destination>/<source>`.
 */
/** ✕ on a route: remove it (the LOG keeps what it was; ↺ / + ROUTE make a new one). */
export function removeMapping(id: string, by?: string): void {
  const m = mappings().find((x) => x.id === id);
  if (!m) return;
  setMappings(mappings().filter((x) => x.id !== id));
  routeValues.delete(id);
  routeSends.delete(id);
  log('info', 'routing', `route removed · ${m.src} → ${m.addr} (${m.target})${by ? ` (${by})` : ''}`);
}

export function updateMapping(id: string, patch: Partial<Mapping>): void {
  const all = mappings();
  setMappings(all.map((m) => {
    if (m.id !== id) return m;
    const next: Mapping = { ...m, ...patch };
    if (patch.addr !== undefined && patch.addrAuto === undefined) next.addrAuto = false;
    const retarget = patch.curve !== undefined || patch.target !== undefined || patch.kind !== undefined;
    if (retarget && next.addrAuto !== false) next.addr = autoAddressFor(next, all.filter((o) => o.id !== id));
    return next;
  }));
}

/**
 * The source picker's choice. An automatic address normally follows the source (key_cut becomes
 * key_cut_threshold) — right for a new route, wrong when a lane replaces another and the receiver
 * already listens on the old address. keepAddr leaves the address as it is and stops it following
 * (the same state as an address typed by hand; ↺ re-arms it).
 */
export function setRouteSource(id: string, source: Pick<RouteSource, 'v' | 'name' | 'color'>, keepAddr = false): Mapping | null {
  const m = mappings().find((x) => x.id === id);
  if (!m) return null;
  const patch: Partial<Mapping> = { curve: source.v, src: source.name, color: source.color };
  if (keepAddr) patch.addrAuto = false;
  updateMapping(id, patch);
  const next = mappings().find((x) => x.id === id) || null;
  if (next) log('info', 'routing', `source → ${source.name} · ${next.addr === m.addr ? `address stays ${next.addr}` : `address ${m.addr} → ${next.addr}`}`);
  // its own GATE may not fit the new source (a level source with REPEAT off: nothing opens it) [0.42.0]
  const problem = next?.gate?.enabled ? gateSourceProblem(next.gate, next) : '';
  if (next && problem) log('warn', 'routing', `${next.src} · its GATE never opens now — ${problem}`);
  return next;
}

/** the next CC (1–119, never bank select 0 / 32) no other MIDI CC route uses on channel ch0 */
function nextFreeCc(others: readonly Pick<Mapping, 'kind' | 'addr'>[], ch0: number): number {
  const used = new Set(others.filter((o) => o.kind === 'MIDI').map((o) => parseMidiAddr(o.addr)).filter((p) => p && p.ch === ch0).map((p) => p!.cc));
  let cc = 1;
  while (cc < 120 && (used.has(cc) || cc === 32)) cc++;
  return Math.min(cc, 119);
}

/**
 * The row's kind select [0.42.0]: OSC / DMX as the kind has always changed (an automatic address follows); MIDI CC → the
 * next free CC on the channel the route's MIDI address had (else 1); MIDI NOTE → the next free note from 36 on the channel
 * of its MIDI CC address (else 10). The GATE is left as it is.
 */
export function setRouteKind(id: string, choice: RouteKindChoice): void {
  const all = mappings();
  const m = all.find((x) => x.id === id);
  if (!m || routeKindChoice(m) === choice) return;
  const others = all.filter((o) => o.id !== id);
  if (choice === 'OSC' || choice === 'DMX') updateMapping(id, { kind: choice });
  else {
    const cc = m.kind === 'MIDI' ? parseMidiAddr(m.addr) : null;
    const note = m.kind === 'MIDI' ? parseMidiNoteAddr(m.addr) : null;
    let addr: string;
    if (choice === 'MIDI CC') { const ch0 = note?.ch ?? 0; addr = `MIDI CC ${nextFreeCc(others, ch0)} · ch ${ch0 + 1}`; }
    else { const ch0 = cc ? cc.ch : NOTE_DEFAULT_CH1 - 1; addr = midiNoteAddr(nextFreeNote(others, ch0, NOTE_DEFAULT_NOTE), ch0 + 1); }
    setMappings(all.map((x) => (x.id === id ? { ...x, kind: 'MIDI' as const, addr, addrAuto: true } : x)));
  }
  const next = mappings().find((x) => x.id === id);
  if (!next) return;
  const what = choice === 'MIDI NOTE' ? 'MIDI NOTE — one note per GATE opening' : choice === 'MIDI CC' ? 'MIDI CC — the value as a controller, 0–127' : choice;
  log('info', 'routing', `${next.src} → ${next.addr} · ${what}`);
}

/**
 * A destination's ALL LEVEL set or cleared [0.31.0]: the every-song OSC routes whose address is still automatic take their new
 * address (the operator asked for it — a typed address never moves). One LOG line says how many; returns that count.
 */
export function setDestAllLevel(index: number, level: string, by?: string): { level: string; moved: { id: string; from: string; to: string }[] } {
  const set = useSettings.getState().set, dest = set.dests[index];
  if (!dest) throw new Error(`no destination ${index}`);
  const norm = normalizeAllLevel(level);
  if (norm === null) throw new Error('an ALL LEVEL is one address level: up to 32 letters, digits, _ or -');
  if ((normalizeAllLevel(dest.allLevel ?? '') ?? '') === norm) return { level: norm, moved: [] };
  useSettings.getState().updateDest(index, { allLevel: norm });
  const all = mappings(), moved: { id: string; from: string; to: string }[] = [];
  const next = all.map((m) => {
    if (m.kind !== 'OSC' || m.songId || m.addrAuto === false) return m;
    const addr = autoAddress(m);
    if (addr === m.addr) return m;
    moved.push({ id: m.id, from: m.addr, to: addr });
    return { ...m, addr };
  });
  if (moved.length) setMappings(next);
  log('info', 'routing', `${dest.name} · ALL LEVEL ${norm ? `"${norm}" — every-song routes send to /strukture/…/${norm}/<source>` : 'cleared — every-song routes send to /strukture/…/<source>'} · ${moved.length} automatic address${moved.length === 1 ? '' : 'es'} moved${by ? ` (${by})` : ''}`);
  return { level: norm, moved };
}

/** ↺ on a route: rename it automatically for its kind and let it follow future source / destination changes again. */
export function resetMappingAddress(id: string): void {
  const all = mappings();
  const m = all.find((x) => x.id === id);
  if (!m) return;
  const addr = autoAddressFor(m, all.filter((o) => o.id !== id));
  setMappings(all.map((x) => (x.id === id ? { ...x, addr, addrAuto: true } : x)));
  log('info', 'routing', `${m.src} → ${addr}`);
}

// ---------- OSC / MIDI output ----------

/** Resolve a mapping's target to an OSC destination from Settings (by name, else the first enabled). */
/**
 * Where a route's target goes: the enabled Settings destination whose name matches the target,
 * else the first enabled destination (`byName` false — ROUTING shows that under the row, since a
 * route aimed at a name with no destination of its own lands somewhere else).
 */
export function destFor(target: string, all: readonly OscDest[] = useSettings.getState().set.dests): { host: string; port: number; name: string; byName: boolean } | null {
  // a host still being typed in Settings is not a destination yet (engine/oscHost.ts)
  const dests = all.filter((d) => d.on && isSendableHost(d.host));
  const byName = dests.find((d) => d.name.toLowerCase().includes(target.toLowerCase()) || target.toLowerCase().includes(d.name.toLowerCase().split(' ')[0]));
  const d = byName || dests[0];
  return d ? { host: d.host, port: Number(d.port) || 9000, name: d.name, byName: !!byName } : null;
}

/** Parse "MIDI CC 74 · ch 1" → { cc: 74, ch: 0 } (0-based channel). A MIDI NOTE address is never a CC [0.42.0]. */
export function parseMidiAddr(addr: string): { cc: number; ch: number } | null {
  if (isMidiNoteAddr(addr)) return null;
  const m = /cc\s*(\d+)(?:.*?ch\s*(\d+))?/i.exec(addr);
  if (!m) return null;
  return { cc: Math.max(0, Math.min(127, Number(m[1]))), ch: Math.max(0, Math.min(15, (Number(m[2] || 1) || 1) - 1)) };
}

export const oscMonitor: string[] = [];
let monI = 0;
let lastSend = 0;
let midiOut: { send: (data: number[]) => void } | null = null;
let midiOutRaw: unknown = null;
let midiTried = false;
type CcPort = { name?: string; send: (d: number[]) => void };
/** ROUTING's own Web MIDI access, asked once when midi.ts has none yet (CC routes send before MIDI is started) */
let ownAccess: { outputs: { values(): IterableIterator<unknown> } } | null = null;

/** ROUTING's MIDI CC output (Settings › MIDI › Output device, else the first port — as CC routes have always gone) [0.42.0] */
export function midiCcOut(): { send(d: number[]): void } | null {
  ensureMidi();
  return midiOut;
}

/**
 * The port CC routes and PANIC send to, chosen again from the setting every time [0.45.0]: the Output device when it is
 * connected, else the first port — what the ROUTING row and SHOW CHECK say. (Before, the first port found was kept: a
 * show opened from another computer, or a new choice of a port that is not connected, kept sending to the old one.)
 * Both ways to the port hand on a held port (BACKUP [0.43.0]): a STANDBY computer's CC routes and PANIC send nothing.
 */
function ensureMidi() {
  const wanted = useSettings.getState().set.midiOut;
  const viaLearn = midiOutput(wanted) ?? midiOutput('');   // the chosen port; None, or one not connected: the first
  if (viaLearn && viaLearn.send) { setCcPort(viaLearn); return; }
  if (ownAccess) {
    const outs = [...ownAccess.outputs.values()] as CcPort[];
    setCcPort(outs.find((o) => o.name && wanted && wanted !== 'None' && o.name === wanted) ?? outs[0] ?? null);
    return;
  }
  if (midiTried) return;
  midiTried = true;
  const nav = navigator as Navigator & { requestMIDIAccess?: () => Promise<{ outputs: { values(): IterableIterator<unknown> } }> };
  if (!nav.requestMIDIAccess) return;
  nav.requestMIDIAccess().then((access) => {
    ownAccess = access;
    ensureMidi();
    if (midiOutRaw) log('info', 'midi', `MIDI out → ${(midiOutRaw as CcPort).name || 'output'}`);
  }).catch(() => { /* no MIDI */ });
}

function setCcPort(port: unknown): void {
  if (port === midiOutRaw) return;
  midiOutRaw = port;
  midiOut = port ? heldMidiPort(port as { send: (data: number[]) => void }) : null;
}

/**
 * True while ROUTING has something to stream: the song playing, the capture live, LIVE ANALYSIS running, a plugin
 * delivering lanes, ESSENTIA hearing the capture, or a DJ deck playing (DECK· and the decks' Essentia sources) [0.35.1],
 * or a FILLER running — its loops play on the live beat with the transport stopped [0.58.0].
 */
export function routingStreaming(playing: boolean): boolean {
  return playing || rtLive() || liveRunning() || analyzersLive() || essLive() || decksPlaying() || fillerRunning();
}

/** PANIC's question [0.64.0]: what keeps ROUTING streaming with the transport stopped — "a DJ deck still streams"; '' = nothing. */
function stillStreaming(): string {
  if (!routingStreaming(useTransport.getState().playing)) return '';
  const what = [
    useTransport.getState().playing && 'the transport',
    (rtNativeLive() || liveRunning()) && 'the live input',
    analyzersLive() && 'a plugin',
    essLive() && 'ESSENTIA',
    decksPlaying() && 'a DJ deck',
    fillerRunning() && 'a filler',
  ].filter((x): x is string => !!x);
  return `${what.length > 1 ? `${what.slice(0, -1).join(', ')} and ${what.at(-1)}` : what[0] ?? 'a source'} still ${what.length > 1 ? 'stream' : 'streams'}`;
}
setStreamingHook(stillStreaming);

/** Last `/strukture/realtime/*` packet text for the REALTIME footer. */
export let rtLastPacket = '';

/** Every argument is typed ({ f } / { i }): the OSC type tag is the route's choice, never a side effect of the value being whole. */
export interface OscPacket {
  host: string; port: number; address: string; args: RouteArg[];
  /** packets of one send tick to a TIME destination share a bundle id: the native side sends them as ONE OSC bundle [0.31.0] */
  bundle?: number;
}

/** Universe and channel of a DMX route, null when its address names no channel 1–512. */
function dmxSlot(addr: string): { universe: number; ch: number } | null {
  const p = parseDmxAddr(addr);
  return p && p.ch >= 1 && p.ch <= 512 ? p : null;
}

/**
 * Everything one send tick emits. Only the ROUTING panel's enabled routes go
 * out — OSC routes as packets to their destination, MIDI routes as CC bytes,
 * DMX routes as Art-Net: while any DMX route is on, every universe of
 * Settings › ART-NET DMX OUT goes out (two routes on one channel: the higher
 * level; a route above the universe count is not sent).
 * The eleven `/strukture/realtime/*` lanes are added only when Settings ›
 * OSC › "Default realtime lanes" is on (off by default). OSC routes leave as
 * float32 unless the row's chip says INT; the realtime lanes are always float32.
 * A route whose source is gone (routeSourceMissing) emits nothing at all — unless an OVERRIDE stands on it.
 * Every value is routeLive's [0.42.0]: RESPONSE, GATE, INT, OVERRIDE, BLACKOUT. EDGES and MIDI NOTE routes are the edge
 * engine's (gateRuntime.ts) and leave nothing here. `dmxOnly`: the DMX routes alone (a GATE edge's frame).
 */
export function collectOutputs(t: number, fi: number, opts: { natOsc: boolean; blackout: boolean; at?: number; only?: (dest: string | null) => boolean; oscOnly?: boolean; dmxOnly?: boolean }): { packets: OscPacket[]; dests: string[]; shown: { addr: string; v: number; type?: OscArgType; dmx?: number }[]; midi: number[][]; dmx: DmxFrame[]; rtLast: string; provenance: (RouteProvenance | undefined)[] } {
  const packets: OscPacket[] = [];
  // the destination each packet goes to (its name), beside it: a TIME destination's packets become one bundle [0.31.0]
  const dests: string[] = [];
  const provenance: (RouteProvenance | undefined)[] = [];
  const shown: { addr: string; v: number; type?: OscArgType; dmx?: number }[] = [];
  const midi: number[][] = [];
  const dmx = new Map<number, number[]>();
  let dmxRoutes = 0;
  const zeroIfBlackout = (v: number) => (opts.blackout ? 0 : v);
  const at = opts.at ?? performance.now();
  for (const m of activeMappings()) {
    if (!m.on) continue;
    if (opts.dmxOnly && m.kind !== 'DMX') continue;
    // a tick sends for some destinations only (one with its own RATE goes on its own timer) [0.31.0]
    const to = m.kind === 'OSC' ? destFor(m.target) : null;
    if (m.kind === 'OSC' ? opts.only && !opts.only(to?.name ?? null) : opts.oscOnly) continue;
    // a source that is gone sends nothing (not a 0): the receiver keeps what it has until the route gets a source again
    const L = routeLive(m, t, fi, opts.blackout);
    if (L.value === null) { routeValues.delete(m.id); continue; }
    if (!L.inStream) continue;
    const v = L.value;
    if (m.kind === 'OSC') {
      // the value as it leaves: an INT route shows and reports the rounded 0 / 1, not the source level
      const arg = routeArg(v, routeArgType(m), routeIntsOf(m));
      shown.push({ addr: m.addr, v: routeArgValue(arg), type: routeArgType(m) });
      routeValues.set(m.id, routeArgValue(arg));
      const d = to;
      if (d && m.addr.startsWith('/')) {
        packets.push({ host: d.host, port: d.port, address: m.addr, args: [arg] });
        dests.push(d.name);
        noteRouteSend(m.id, at);
        const compiled = m.response ? compiledResponses.get(m.response) : undefined;
        const gated = !!L.gate, ovr = L.override !== null;
        provenance.push(compiled || gated || ovr ? { routeId: m.id, source: m.src, input: L.input ?? 0, output: routeArgValue(arg), response: compiled?.label ?? '', blackout: opts.blackout, ...(gated ? { gate: 'stream' as const } : {}), ...(ovr ? { override: true } : {}) } : undefined);
      }
      continue;
    }
    routeValues.set(m.id, v);
    if (m.kind === 'MIDI') { shown.push({ addr: m.addr, v }); const p = parseMidiAddr(m.addr); if (p) { midi.push([0xb0 | p.ch, p.cc, Math.round(v * 127)]); noteRouteSend(m.id, at); } }
    if (m.kind === 'DMX') {
      const slot = dmxSlot(m.addr);
      dmxRoutes++;
      shown.push({ addr: m.addr, v, dmx: dmxLevel(v) });
      if (slot) {
        const ch = dmx.get(slot.universe) ?? [];
        ch[slot.ch - 1] = Math.max(ch[slot.ch - 1] ?? 0, dmxLevel(v));
        dmx.set(slot.universe, ch);
        noteRouteSend(m.id, at);
      }
    }
  }
  const baked = opts.oscOnly ? null : bakedDmx?.at(t) ?? null;
  if (baked && !opts.blackout) addBaked(dmx, baked);          // (under BLACKOUT its universes go out at 0, as the routes' do)
  const darken = !baked && !dmxRoutes && opts.blackout && !opts.oscOnly && bakedDark > 0;
  if (darken) bakedDark--;
  let rtLast = '';
  const rtDest = opts.natOsc && !opts.dmxOnly ? destFor('') : null;
  if (opts.natOsc && !opts.dmxOnly && (!opts.only || opts.only(rtDest?.name ?? null))) {
    const rv = currentRtVals(fi);
    const d = rtDest;
    for (const [k] of RT_LANES) {
      const v = zeroIfBlackout(Math.min(1, rv[k] * rtGain(k)));
      if (d) { packets.push({ host: d.host, port: d.port, address: `/strukture/realtime/${k}`, args: [routeArg(v)] }); dests.push(d.name); provenance.push(undefined); }
      rtLast = `/strukture/realtime/${k} ${v.toFixed(2)}`;
    }
  }
  return { packets, dests, shown, midi, dmx: dmxRoutes || baked || darken ? artnetFrames(dmx, artnetUniverseCount(useSettings.getState().set)) : [], rtLast, provenance };
}

/**
 * DMX a song brings by itself: the bake STAGE DESIGN plays. Its levels go out in the same frames as the DMX routes' (the
 * higher of the two on a channel both use), so BLACKOUT, PANIC, STANDBY, the target and the frame rate hold for it as well.
 */
export interface BakedDmx {
  /** universe → 512 values at a song second; null while none plays */
  at(t: number): ReadonlyMap<number, Uint8Array> | null;
  /** the universes of the bake that plays; none = none plays */
  universes(): number[];
}
let bakedDmx: BakedDmx | null = null;
/**
 * The zeros still owed to lamps a bake lit. They keep its last levels when nothing sends DMX after it (a song without a
 * bake, a filler, PLAY BAKE off), so BLACKOUT and PANIC take them down even then. BLACKOUT sends a second or so of
 * frames, as one can get lost, and then leaves the universes to whoever else sends on them.
 */
let bakedDark = 0;
const BAKED_DARK_FRAMES = 40;
/** engine/stageDesignStore.ts sets it at load (routing imports no bridge). */
export function setBakedDmx(b: BakedDmx | null): void {
  bakedDmx = b;
}

function addBaked(levels: Map<number, number[]>, baked: ReadonlyMap<number, Uint8Array>): void {
  bakedDark = BAKED_DARK_FRAMES;
  for (const [universe, values] of baked) {
    const ch = levels.get(universe);
    if (!ch) { levels.set(universe, Array.from(values)); continue; }
    for (let i = 0; i < values.length; i++) if (values[i] > (ch[i] ?? 0)) ch[i] = values[i];
  }
}

/** The Art-Net frames of the DMX routes alone at t — what a GATE edge or an OVERRIDE sends at once [0.42.0]. */
export function collectDmx(t: number, blackout: boolean): DmxFrame[] {
  return collectOutputs(t, frameIndex(t), { natOsc: false, blackout, dmxOnly: true }).dmx;
}

/** The DMX routes of the active song and the universes they fill (Settings › OSC & NETWORK › ART-NET DMX OUT). */
function dmxRouteInfo(): DmxRouteInfo {
  const routes = activeMappings().filter((m) => m.on && m.kind === 'DMX');
  const baked = bakedDmx?.universes() ?? [];
  const universes = [...new Set([...routes.map((m) => dmxSlot(m.addr)?.universe).filter((u): u is number => u != null), ...baked])].sort((a, b) => a - b);
  return { routes: routes.length, universes, ...(baked.length ? { baked: true } : {}) };
}
setDmxRouteInfo(dmxRouteInfo);
// BEAT GATES read a plugin lane's kind (a hit or pulse lane opens a GATE as it rises) without importing the plugins [0.42.0]
setPluginLaneKind((key) => analyzerLane(key)?.kind ?? 'level');

/** How many enabled routes take a realtime lane as their source (REALTIME footer). */
export function routedRtLanes(): number {
  return activeMappings().filter((m) => m.on && m.curve.startsWith('rt:')).length;
}

/** The last value each route sent (route id → 0..1), for the network OSC viewer. */
export const routeValues = new Map<string, number>();
/** When each route last went out (performance.now() ms) and how many sends since the app started [0.31.0]: get_route_values. */
export const routeSends = new Map<string, { at: number; count: number }>();
export function noteRouteSend(id: string, at: number): void {
  const was = routeSends.get(id);
  routeSends.set(id, { at, count: (was?.count ?? 0) + 1 });
}

/** The OSC side of PANIC: a 0 of each route's own type (a float route gets a float 0, which a float-linked parameter accepts), float 0 for the realtime lanes. */
export function zeroPackets(natOsc: boolean): OscPacket[] {
  const packets: OscPacket[] = [];
  for (const m of mappings()) {
    if (m.kind !== 'OSC') continue;
    const d = destFor(m.target);
    if (d && m.addr.startsWith('/')) packets.push({ host: d.host, port: d.port, address: m.addr, args: [routeArg(0, routeArgType(m), routeIntsOf(m))] });
  }
  const d = destFor('');
  if (d && natOsc) {
    for (const [k] of RT_LANES) packets.push({ host: d.host, port: d.port, address: `/strukture/realtime/${k}`, args: [routeArg(0)] });
  }
  return packets;
}

/** PANIC: every enabled route, keyframe track and realtime lane to 0, then MIDI all-notes-off. */
function sendZeros() {
  ensureMidi();   // [0.45.0] the CC 123 below goes to the port the setting names now, with or without a MIDI route
  for (const m of mappings()) {
    if (m.kind === 'MIDI') { ensureMidi(); const p = parseMidiAddr(m.addr); if (p && midiOut) { try { midiOut.send([0xb0 | p.ch, p.cc, 0]); } catch { /* gone */ } } }
  }
  const packets = zeroPackets(useSettings.getState().set.natOsc);
  if (midiOut) for (let ch = 0; ch < 16; ch++) { try { midiOut.send([0xb0 | ch, 123, 0]); } catch { /* gone */ } }
  // the universes DMX goes out on, sent whole at 0 — when the project routes DMX at all, or a bake plays or left lamps lit
  const set = useSettings.getState().set;
  if (mappings().some((m) => m.kind === 'DMX') || bakedDmx?.universes().length || bakedDark > 0) sendDmxFrames(artnetFrames(new Map(), artnetUniverseCount(set)), performance.now(), artnetTarget(set), true);
  bakedDark = 0;
  if (packets.length) {
    const out = withMirror(packets);                      // the zeros are outgoing packets like any other: mirrored and listed
    noteOutgoing(out, 'route');
    if (isNative()) sendOscBatch(out);                    // a destination it cannot reach is a warn line in the LOG (oscSend)
  }
  oscMonitor.length = 0;
  oscMonitor.push('PANIC · all outputs 0');
}
setPanicHook(sendZeros);

// ---------- timing in the live stream [0.31.0] ----------

/** The playhead stamp a TIME destination gets first in every bundle. */
export const TIME_ADDRESS = '/strukture/time';
let bundleSeq = 0;
/** each TIME destination's own tick counter (by name): +1 a bundle, never reset while the app runs */
const destTicks = new Map<string, number>();

/** Where the playhead is in the bars of the song's grid: the bar index (from 0) plus how far into it (PHASE·BAR). */
export function barPositionAt(t: number): number {
  return E.A ? gridBarBeatAt(E.A, t) / 4 : 0;
}

/**
 * `/strukture/time`'s arguments, every one typed: t (float, song seconds — the time the values in the bundle were sampled
 * at, and what get_transport reports), beat (float, the keyframe-lane beat: secondsToBeat, what get_keyframes uses), bar
 * (float, barPositionAt), playing (int 1 / 0), tick (int, the destination's own counter, +1 a bundle) and heard (float,
 * the song second the speakers play at the moment of sending: t minus the audio output latency).
 */
export function timeStampArgs(t: number, playing: boolean, tick: number, heard: number): RouteArg[] {
  const beat = E.A ? secondsToBeat(E.A, t) : 0;
  return [{ f: t }, { f: beat }, { f: barPositionAt(t) }, { i: playing ? 1 : 0 }, { i: tick }, { f: heard }];
}

/**
 * One send tick's packets with every TIME destination's gathered into one OSC bundle that starts with `/strukture/time`
 * (`timed` = the TIME destinations this tick serves; one with no route packets still gets its stamp, so its clock keeps
 * running). The other packets keep their order and stay separate messages. `provenance` stays aligned (the stamp has none).
 */
export function stampPackets(packets: OscPacket[], dests: string[], provenance: (RouteProvenance | undefined)[], timed: readonly Pick<OscDest, 'name' | 'host' | 'port'>[], stamp: { t: number; playing: boolean; heard: number }): { packets: OscPacket[]; provenance: (RouteProvenance | undefined)[] } {
  if (!timed.length) return { packets, provenance };
  const names = new Set(timed.map((d) => d.name));
  const out: OscPacket[] = [], prov: (RouteProvenance | undefined)[] = [];
  packets.forEach((p, i) => { if (!names.has(dests[i])) { out.push(p); prov.push(provenance[i]); } });
  for (const d of timed) {
    const host = destFor(d.name);
    if (!host || host.name !== d.name) continue;          // switched off or no sendable host: nothing goes to it
    const tick = (destTicks.get(d.name) ?? 0) + 1;
    destTicks.set(d.name, tick);
    const bundle = ++bundleSeq;
    out.push({ host: host.host, port: host.port, address: TIME_ADDRESS, args: timeStampArgs(stamp.t, stamp.playing, tick, stamp.heard), bundle });
    prov.push(undefined);
    packets.forEach((p, i) => { if (dests[i] === d.name) { out.push({ ...p, bundle }); prov.push(provenance[i]); } });
  }
  return { packets: out, provenance: prov };
}

/**
 * Route packets out: TIME destinations stamped and bundled, mirrored, listed in OSC COMMANDS › OUTGOING, sent natively.
 * `at` is the song time and transport the values are for (default: the playhead now) — a send tick's, or a GATE edge's.
 */
export function sendRoutePackets(packets: OscPacket[], dests: string[], prov: (RouteProvenance | undefined)[], nowMs: number, timed: OscDest[], at?: { t: number; playing: boolean }): void {
  // (a FILLER's place in its loop while one runs [0.58.0])
  const stamp = at ?? { t: engineNow(), playing: useTransport.getState().playing || fillerRunning() };
  const stamped = stampPackets(packets, dests, prov, timed, { t: stamp.t, playing: stamp.playing, heard: heardPosAt(nowMs) });
  if (!stamped.packets.length) return;
  const out = withMirror(stamped.packets);                // + a copy of each to the MIRROR viewer when one is set
  noteOutgoing(out, 'route', nowMs, mirrorOutgoingProvenance(stamped.packets, out, stamped.provenance)); // send-time metadata never enters the OSC packet
  if (isNative()) sendOscBatch(out);                      // a destination it cannot reach is a warn line in the LOG (oscSend)
}

/** The enabled destinations with their own RATE (sent by the rate timer, not the frame loop). */
function ratedDests(set: Pick<Settings, 'dests'>): OscDest[] {
  return set.dests.filter((d) => d.on && destRateHz(d) > 0 && isSendableHost(d.host));
}

/**
 * One send: the routes of `scope` (all of them, or one destination's) collected at `t`, TIME destinations stamped and
 * bundled, sent. The frame loop's sends carry MIDI, DMX, the realtime lanes and the MON line as well; a RATE send is OSC only.
 */
function sendTick(t: number, nowMs: number, playing: boolean, set: Settings, scope: { only?: (dest: string | null) => boolean; oscOnly?: boolean; timed: OscDest[]; force?: boolean }): void {
  const fi = frameIndex(t);
  const { packets, dests, shown, midi, dmx, rtLast, provenance } = collectOutputs(t, fi, { natOsc: set.natOsc, blackout: isBlackout(), at: nowMs, only: scope.only, oscOnly: scope.oscOnly });
  if (!scope.oscOnly) {
    rtLastPacket = rtLast;
    if (midi.length) {
      ensureMidi();
      if (midiOut) for (const b of midi) { try { midiOut.send(b); } catch { /* device gone */ } }
    }
    sendDmxFrames(dmx, nowMs, artnetTarget(set), scope.force);
  }
  // (a FILLER's loops play with the transport stopped: TIME says playing 1 while one runs [0.58.0])
  sendRoutePackets(packets, dests, provenance, nowMs, scope.timed, { t, playing: playing || fillerRunning() });
  if (!scope.oscOnly && shown.length) {
    monI += 1;
    const m = shown[monI % shown.length];
    // an OSC route shows the type it left as: "f 0.50" / "i 1"; a DMX route its channel value: "0.50 = 128"
    oscMonitor.push(m.type ? `${m.addr} ${m.type} ${m.type === 'i' ? m.v : m.v.toFixed(2)}` : m.dmx != null ? `${m.addr} ${m.v.toFixed(2)} = ${m.dmx}` : `${m.addr} ${m.v.toFixed(2)}`);
    if (oscMonitor.length > 3) oscMonitor.shift();
  }
}

/**
 * One send of every active route at the playhead with nothing streaming (BLACKOUT switched on or released then) [0.64.0]:
 * a RATE destination's routes too, and the DMX frame forced — no later frame would bring what is left out.
 */
export function sendRoutesOnce(nowMs = performance.now()): void {
  const set = useSettings.getState().set;
  sendTick(engineNow(), nowMs, false, set, { timed: set.dests.filter((d) => d.on && d.timestamp), force: true });
}

// the RATE timer: started while a destination has its own rate, stopped when none has
const RATE_TIMER_MS = 2;
let rateTimer: ReturnType<typeof setInterval> | null = null;
const destDue = new Map<string, number>();
let rateWasLive = false;
function ensureRateTimer(set: Pick<Settings, 'dests'>): void {
  const want = ratedDests(set).length > 0;
  if (want && !rateTimer) rateTimer = setInterval(() => { try { routeRateTick(performance.now()); } catch { /* the next tick tries again */ } }, RATE_TIMER_MS);
  else if (!want && rateTimer) stopRateTimer();
}
/** Stop the RATE timer (no destination has a rate any more; tests). */
export function stopRateTimer(): void {
  if (rateTimer) clearInterval(rateTimer);
  rateTimer = null; destDue.clear(); rateWasLive = false;
}

/**
 * The RATE timer's tick: each destination with its own rate gets a send when its time has come — on a schedule, so
 * 60 Hz is 60 sends a second on average whatever the timer's step; one that fell far behind (a stall) starts again from
 * now instead of bursting. The first tick of a stream sends at once.
 */
export function routeRateTick(nowMs: number): void {
  const set = useSettings.getState().set;
  const playing = useTransport.getState().playing;
  const live = routingStreaming(playing);
  if (!live) { rateWasLive = false; destDue.clear(); return; }
  const started = !rateWasLive;
  rateWasLive = true;
  let t: number | null = null;
  const rated = ratedDests(set);
  // a destination not sent now (switched off, its RATE 0, its host being typed) keeps no schedule: back, its first send
  // goes at once — the time it was away is its own, never a pause of StruKture's that skipped its sends [0.40.0]
  for (const name of destDue.keys()) if (!rated.some((d) => d.name === name)) destDue.delete(name);
  for (const d of rated) {
    const period = 1000 / destRateHz(d), due = destDue.get(d.name);
    if (!started && due !== undefined && nowMs < due) continue;
    // a whole period or more behind: the page paused, and the sends it skipped are machine health's (SHOW CHECK) [0.40.0]
    const late = due !== undefined && nowMs - due >= period;
    if (late) noteRateSkip(d.name, destRateHz(d), nowMs - due!, nowMs);
    destDue.set(d.name, due !== undefined && !late ? due + period : nowMs + period);
    t ??= engineNow();
    sendTick(t, nowMs, playing, set, { only: (n) => n === d.name, oscOnly: true, timed: d.timestamp ? [d] : [] });
  }
}

/**
 * A destination's RATE and / or TIME set [0.31.0] (Settings › OSC & NETWORK, set_destination): stored with the project,
 * one LOG line, and the rate timer started or stopped at once. rateHz 0 = the Send interval; otherwise 1–120.
 */
export function setDestTiming(index: number, change: { rateHz?: number; timestamp?: boolean }, by?: string): OscDest {
  const set = useSettings.getState().set, dest = set.dests[index];
  if (!dest) throw new Error(`no destination ${index}`);
  const patch: Partial<OscDest> = {};
  if (change.rateHz !== undefined) {
    const r = change.rateHz;
    if (!Number.isFinite(r) || r < 0 || r > DEST_RATE_MAX_HZ) throw new Error(`a destination's rate is 1–${DEST_RATE_MAX_HZ} Hz, or 0 to follow the send interval`);
    patch.rateHz = r > 0 ? Math.max(1, r) : 0;
  }
  if (change.timestamp !== undefined) patch.timestamp = !!change.timestamp;
  useSettings.getState().updateDest(index, patch);
  const d = useSettings.getState().set.dests[index];
  const hz = destRateHz(d);
  log('info', 'routing', `${d.name} · ${hz ? `RATE ${hz} Hz, its own timer` : `RATE: the send interval (${set.oscMs || 66} ms)`} · TIME ${d.timestamp ? `on — each send is a bundle starting with ${TIME_ADDRESS}` : 'off'}${by ? ` (${by})` : ''}`);
  ensureRateTimer(useSettings.getState().set);
  return d;
}
const DEST_RATE_MAX_HZ = 120;

let wasLive = false;

/**
 * The stream starts again (BACKUP [0.43.0], a takeover's `routing` step): the next frame's send and each RATE
 * destination's go at once, as a play's first values do — the outputs a STANDBY held come back without waiting out the
 * send interval.
 */
export function resetRoutingStream(): void {
  wasLive = false;
  rateWasLive = false;
}

export function routingTick(t: number, playing: boolean): void {
  const nowMs = performance.now();
  const set = useSettings.getState().set;
  ensureRateTimer(set);
  // stream while the song plays, native capture feeds the lanes, LIVE ANALYSIS runs or a plugin delivers lanes — no song required
  const live = routingStreaming(playing);
  // the first tick of a stream goes at once: a play's first values no longer wait out the send interval [0.31.0]
  const started = live && !wasLive;
  wasLive = live;
  const interval = set.oscMs || 66;
  if (!started && nowMs - lastSend < interval) return;
  lastSend = nowMs;
  if (!live) { rtLastPacket = ''; return; }
  // the destinations with their own RATE are the rate timer's; the frame loop sends the rest at the send interval
  const rated = new Set(ratedDests(set).map((d) => d.name));
  // playing, the values (and a TIME destination's stamp) are for the playhead as the send leaves, not as the frame began;
  // a FILLER's for its place in its loop as the send leaves [0.58.0]
  sendTick(fillerRunning() ? fillerLoopSec() : playing ? now() : t, nowMs, playing, set, { only: rated.size ? (n) => !n || !rated.has(n) : undefined, timed: set.dests.filter((d) => d.on && d.timestamp && !rated.has(d.name)) });
}

/** Current level for the given band as a routing source (used by tests). */
export function bandRouteLevel(bandId: string, t: number): number {
  const b = E.bands.find((x) => x.id === bandId);
  if (!b || !b.curve) return 0;
  const lv = anLevel(b, t);
  return lv < b.thr ? 0 : Math.max(0, Math.min(1, (lv - b.thr) / Math.max(6, -b.thr)));
}

export { bandLevel01, AN_DB, now };
