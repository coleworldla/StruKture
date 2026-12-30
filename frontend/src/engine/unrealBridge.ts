/**
 * UNREAL BRIDGE [0.41.0] — the panel's rules, pure: the device prefs and the per-song record read back safely, what
 * Unreal reports (its level, its bindings, a bake report) flattened so nothing throws on junk, the lane names CREATE
 * LANES gives a property and how they read back, the bake stamp that says whether the lanes changed since, the frame
 * rates a Level Sequence takes, and every line the panel, Settings, the LOG and the unreal_ tools show.
 *
 * BLENDER BRIDGE [0.72.0] is the same bridge to another program: the rules take the product (bridgeProduct.ts), Unreal's
 * unless told otherwise, and the lines name it.
 *
 * No store import: bridgeStore.ts and bridgeLink.ts connect these rules to the running show; the protocol's constants
 * and types are engine/unrealProtocol.ts, the lanes feed's types engine/lanesFeedTypes.ts.
 */
import type { KfTrack } from './state';
import type { LanesFeed } from './lanesFeedTypes';
import { fmtRangeNumber, fnv, niceAbove, notchNorm, parseNotchLaneName } from './notchBridge';
import { fpsRational, tcFps } from '@/time/smpte';
import { UNREAL, type BridgeProduct } from './bridgeProduct';
import {
  UNREAL_FPS_CHOICES,
  UNREAL_HEARD_SEC, unrealPortProblem,
  type UnrealBakeExisting, type UnrealBakeLane, type UnrealBindingRow, type UnrealBridgeStatus, type UnrealConnection, type UnrealIface, type UnrealOrigin,
} from './unrealProtocol';

// ---------- the panel's timings and limits ----------

/**
 * UNREAL_NOT_DRAWING_MS: the connection strip's amber — Unreal's own figure in its last hello (unrealHelloAppliedAgoMs), not
 * the status's, which adds the hello's age (up to the 1 s between hellos). UNREAL_LIVE_NOT_DRAWING_MS: the TEST LIVE line's
 * red and SHOW CHECK's, on the status's figure. UNREAL_START_RETRY_MS: a start that failed for a reason that can clear by
 * itself (the adapter not up yet, the port still held) is tried again this often while the switch is on.
 */
export const UNREAL_STATUS_POLL_MS = 500, UNREAL_STATUS_POLL_BUSY_MS = 250, UNREAL_TOKEN_CONFIRM_MS = 4000, UNREAL_TOKEN_SHOW_MS = 10000,
  UNREAL_MCP_BAKE_WAIT_MS = 45000, UNREAL_INSPECT_REFRESH_MS = 30000, UNREAL_MAX_PROPERTIES = 2000, UNREAL_NOT_DRAWING_MS = 500,
  UNREAL_LIVE_NOT_DRAWING_MS = 3000, UNREAL_START_RETRY_MS = 5000;

/** The start failures that can clear by themselves: the bridge tries again every UNREAL_START_RETRY_MS while its switch is on. */
export const UNREAL_RETRY_START_CODES: readonly string[] = ['interface-missing', 'port-in-use', 'listen-failed'];

/** BAKE's frame rates: PROJECT is TIMECODE's (Settings › TIMECODE), the rest explicit. */
export { UNREAL_FPS_CHOICES };
export type UnrealFpsChoice = (typeof UNREAL_FPS_CHOICES)[number];

export type UnrealTone = 'off' | 'wait' | 'ok' | 'bad';
export interface UnrealLine { text: string; tone: UnrealTone }

// ---------- device prefs (persist/prefs.ts keeps them) ----------

/** Settings › UNREAL BRIDGE on this device: the switch, the network ('' = not picked), its name, the port, the beacon, routed computers. */
export interface UnrealBridgePrefs { on: boolean; iface: UnrealIface; ifaceName: string; port: number; beacon: boolean; allowRouted: boolean }

const DOTTED = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/**
 * Why a bridge cannot take a port ('' when it can): the table every part of StruKture shares, where each of the two
 * bridges may take its own default and never the other's [0.72.0].
 */
export function bridgePortProblem(port: number, P: BridgeProduct = UNREAL): string {
  if (P.key === 'unreal') return unrealPortProblem(port);
  if (port === P.port) return '';
  if (port === P.beaconPort) return `the bridge's beacon uses ${P.beaconPort}`;
  if (port === UNREAL.port || port === UNREAL.beaconPort) return `the ${UNREAL.bridge} uses ${UNREAL.port} and ${UNREAL.beaconPort}`;
  return unrealPortProblem(port);
}

/** Saved prefs read back: on only when true; a network that is '', 'all', '127.0.0.1' or a dotted IPv4 (else ''); a port the bridge may take (else its default). */
export function readUnrealBridgePrefs(v: unknown, P: BridgeProduct = UNREAL): UnrealBridgePrefs {
  const s = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};
  const iface = typeof s.iface === 'string' ? s.iface.trim() : '';
  const okIface = iface === '' || iface === 'all' || iface === '127.0.0.1' || DOTTED.test(iface);
  const port = typeof s.port === 'number' && bridgePortProblem(s.port, P) === '' ? s.port : P.port;
  return {
    on: s.on === true,
    iface: okIface ? iface : '',
    ifaceName: okIface && typeof s.ifaceName === 'string' ? s.ifaceName.slice(0, 128) : '',
    port,
    beacon: s.beacon !== false,
    allowRouted: s.allowRouted === true,
  };
}

// ---------- the per-song record (SongData.unreal, saved in the project) ----------

/** A BAKE's frame rate as a fraction, with drop-frame and the label the panel shows. */
export interface UnrealFps { num: number; den: number; df: boolean; label: string }

/**
 * What a good bake leaves on the song: enough to say whether its lanes, or TIMECODE's rate, changed since. `keysVersion`
 * hashes the baked lanes and the song's timing (unrealKeysVersion), `lanesKey` the lanes alone (unrealLanesKey) — what a
 * song not opened this session, whose analysis is not in memory, is judged by.
 */
export interface UnrealBakeStamp {
  at: string; assetPath: string; revision: string; lanes: string[]; keysVersion: string; lanesKey: string; lanesVersion: string;
  fps: UnrealFps; fpsChoice: UnrealFpsChoice; startAt: 'song' | 'timecode';
  moods: { name: string; weight: number }[]; worstError: number; gapToPlayback: number | null; frames: number; audio: boolean;
}

/** UNREAL BRIDGE on a song: the lanes it made or Unreal bound, BAKE's asset name, the last bake. */
export interface UnrealSongRecord { lanes: string[]; assetName?: string; bake?: UnrealBakeStamp }

const isStr = (v: unknown): v is string => typeof v === 'string';
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const strOr = (v: unknown, d = ''): string => (typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : d);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * A saved record read back against the song's lanes: lane ids the song still has are kept; a bake without its string
 * keysVersion, time or asset path, or without its lane list, is dropped; nothing left → undefined.
 */
export function sanitizeUnrealRecord(raw: unknown, tracks: readonly KfTrack[]): UnrealSongRecord | undefined {
  const r = obj(raw);
  if (!Object.keys(r).length) return undefined;
  const have = new Set(tracks.map((t) => t.id));
  const lanes = [...new Set(arr(r.lanes).filter((x): x is string => isStr(x) && have.has(x)))];
  const out: UnrealSongRecord = { lanes };
  if (isStr(r.assetName) && r.assetName.trim()) out.assetName = r.assetName.trim().slice(0, 64);
  const b = obj(r.bake);
  if (isStr(b.keysVersion) && isStr(b.at) && isStr(b.assetPath) && Array.isArray(b.lanes)) {
    const f = obj(b.fps);
    const num = fin(f.num) ?? 30, den = fin(f.den) ?? 1;
    const choice = (UNREAL_FPS_CHOICES as readonly string[]).includes(String(b.fpsChoice)) ? b.fpsChoice as UnrealFpsChoice : 'project';
    out.bake = {
      at: b.at, assetPath: b.assetPath, revision: strOr(b.revision), lanes: b.lanes.filter(isStr), keysVersion: b.keysVersion, lanesKey: strOr(b.lanesKey), lanesVersion: strOr(b.lanesVersion),
      fps: { num: num > 0 ? num : 30, den: den > 0 ? den : 1, df: f.df === true, label: strOr(f.label, String(num / (den || 1))) },
      fpsChoice: choice, startAt: b.startAt === 'timecode' ? 'timecode' : 'song',
      moods: arr(b.moods).map(obj).filter((m) => isStr(m.name)).map((m) => ({ name: String(m.name), weight: fin(m.weight) ?? 0 })),
      worstError: fin(b.worstError) ?? 0, gapToPlayback: fin(b.gapToPlayback), frames: fin(b.frames) ?? 0, audio: b.audio === true,
    };
  }
  if (!out.lanes.length && !out.assetName && !out.bake) return undefined;
  return out;
}

// ---------- what Unreal reports, flattened ----------

/** One keyable property of the level, its component beside it (2.11's nesting flattened). */
export interface UnrealLevelProperty {
  component: string; componentClass: string; root: boolean;
  name: string; path: string; type: string;
  /** the current value as a number (a bool as 0 / 1), or null when Unreal gave none */
  value: number | null;
  lo: number | null; hi: number | null; suggested: [number, number] | null;
  integer: boolean; keyable: boolean; units: string; ambiguous: boolean; note: string;
}
export interface UnrealLevelActor { name: string; label: string; class: string; path: string; mobility: string; hidden: boolean; properties: UnrealLevelProperty[] }
/** RE-READ's answer: the open level and its actors. `at` = Date.now() when it was read. */
export interface UnrealLevelRead {
  id: string | null; origin: UnrealOrigin; fake: boolean; project: string; level: string; levelVersion: string;
  truncated: boolean; propertiesListed: number; propertiesMatching: number; at: number; actors: UnrealLevelActor[];
}
export interface UnrealBindingsRead { rev: number; song: string; lanesVersion: string; fake: boolean; at: number; rows: UnrealBindingRow[] }
/** A bake report with every field present (2.11), whatever arrived. */
export interface UnrealBakeReportRead {
  id: string | null; ok: boolean; code: string; message: string; assetPath: string; revision: string; existing: UnrealBakeExisting | null;
  lanesVersion: string; fps: [number, number]; frames: number; startTimecode: string; seconds: number; moods: string;
  audio: { included: boolean; assetPath: string; sha256: string; why: string };
  worst: { laneId: string; maxError: number; atSec: number } | null;
  lanes: UnrealBakeLane[]; skipped: { laneId: string; lane: string; why: string }[];
  selfCheck: { frames: number; maxError: number; atSec: number; passed: boolean; reference: string };
  notes: string[]; origin: UnrealOrigin; fake: boolean;
}

/** A property's value as a number: a finite number, a bool as 0 / 1, a plain decimal string; else null. */
function valueOf(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'string' && /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(v.trim())) return Number(v);
  return null;
}
const pair = (v: unknown): [number, number] | null => {
  const a = arr(v);
  const lo = fin(a[0]), hi = fin(a[1]);
  return a.length >= 2 && lo !== null && hi !== null ? [lo, hi] : null;
};

/** `inspect` (2.11) flattened: each actor's properties with their component; a missing field is '', 0, null or []. Never throws. */
export function normalizeInspect(raw: unknown, at: number, meta: { origin?: UnrealOrigin; fake?: boolean } = {}): UnrealLevelRead {
  const r = obj(raw);
  const actors: UnrealLevelActor[] = arr(r.actors).map(obj).map((a) => ({
    name: strOr(a.name), label: strOr(a.label) || strOr(a.name), class: strOr(a.class), path: strOr(a.path) || strOr(a.name), mobility: strOr(a.mobility), hidden: a.hidden === true,
    properties: arr(a.components).map(obj).flatMap((c) => arr(c.properties).map(obj).map((p) => ({
      component: strOr(c.name), componentClass: strOr(c.class), root: c.root === true,
      name: strOr(p.name), path: strOr(p.path), type: strOr(p.type), value: valueOf(p.value),
      lo: fin(p.lo), hi: fin(p.hi), suggested: pair(p.suggested),
      integer: p.integer === true || p.type === 'int', keyable: p.keyable !== false, units: strOr(p.units), ambiguous: p.ambiguous === true, note: strOr(p.note),
    }))).filter((p) => p.name),
  }));
  const listed = fin(r.propertiesListed) ?? actors.reduce((n, a) => n + a.properties.length, 0);
  return {
    id: r.id == null ? null : strOr(r.id), origin: meta.origin ?? (r.origin === 'unreal' || r.origin === 'blender' ? r.origin : 'request'), fake: meta.fake ?? r.fake === true,
    project: strOr(r.project), level: strOr(r.level), levelVersion: strOr(r.levelVersion), truncated: r.truncated === true,
    propertiesListed: listed, propertiesMatching: fin(r.propertiesMatching) ?? listed, at, actors,
  };
}

/** `bindings` (2.10) read back: every row with all its fields. Never throws. */
export function normalizeBindings(raw: unknown, at: number, meta: { fake?: boolean } = {}): UnrealBindingsRead {
  const r = obj(raw);
  const rows: UnrealBindingRow[] = arr(r.rows).map(obj).map((x) => ({
    laneId: strOr(x.laneId), lane: strOr(x.lane), target: strOr(x.target), actor: strOr(x.actor), component: isStr(x.component) && x.component ? x.component : null,
    property: strOr(x.property), lo: fin(x.lo) ?? 0, hi: fin(x.hi) ?? 1, rangeFrom: strOr(x.rangeFrom), integer: x.integer === true,
    groupId: isStr(x.groupId) && x.groupId ? x.groupId : null, status: strOr(x.status, 'unbound'), value: fin(x.value), note: strOr(x.note),
  })).filter((x) => x.laneId);
  return { rev: fin(r.rev) ?? 0, song: strOr(r.song), lanesVersion: strOr(r.lanesVersion), fake: meta.fake ?? r.fake === true, at, rows };
}

/** `bakeReport` (2.11) with every field. Never throws. */
export function normalizeBakeReport(raw: unknown, meta: { origin?: UnrealOrigin; fake?: boolean } = {}): UnrealBakeReportRead {
  const r = obj(raw);
  const ex = obj(r.existing);
  const audio = obj(r.audio);
  const worst = obj(r.worst);
  const sc = obj(r.selfCheck);
  const lanes: UnrealBakeLane[] = arr(r.lanes).map(obj).map((l) => ({
    laneId: strOr(l.laneId), lane: strOr(l.lane), target: strOr(l.target), laneKeys: fin(l.laneKeys) ?? 0, unrealKeys: fin(l.unrealKeys) ?? 0,
    maxError: fin(l.maxError) ?? 0, atSec: fin(l.atSec) ?? 0, selfCheck: strOr(l.selfCheck),
  })).filter((l) => l.laneId);
  const worstLane = Object.keys(worst).length ? { laneId: strOr(worst.laneId), maxError: fin(worst.maxError) ?? 0, atSec: fin(worst.atSec) ?? 0 } : null;
  const frames = fin(r.frames) ?? 0;
  return {
    id: r.id == null ? null : strOr(r.id), ok: r.ok === true, code: strOr(r.code), message: strOr(r.message), assetPath: strOr(r.assetPath), revision: strOr(r.revision),
    existing: Object.keys(ex).length ? {
      songId: strOr(ex.songId), songName: strOr(ex.songName), project: strOr(ex.project), bakedAt: strOr(ex.bakedAt), lanesVersion: strOr(ex.lanesVersion),
      editedInSequencer: ex.editedInSequencer === true, revision: strOr(ex.revision),
    } : null,
    lanesVersion: strOr(r.lanesVersion), fps: pair(r.fps) ?? [0, 1], frames, startTimecode: strOr(r.startTimecode, '00:00:00:00'), seconds: fin(r.seconds) ?? 0,
    moods: strOr(r.moods), audio: { included: audio.included === true, assetPath: strOr(audio.assetPath), sha256: strOr(audio.sha256), why: strOr(audio.why) || strOr(audio.message) },
    worst: worstLane, lanes,
    skipped: arr(r.skipped).map(obj).map((s) => ({ laneId: strOr(s.laneId), lane: strOr(s.lane), why: strOr(s.why) })),
    selfCheck: { frames: fin(sc.frames) ?? frames, maxError: fin(sc.maxError) ?? worstLane?.maxError ?? 0, atSec: fin(sc.atSec) ?? 0, passed: sc.passed === true, reference: strOr(sc.reference) },
    notes: arr(r.notes).filter(isStr), origin: meta.origin ?? (r.origin === 'unreal' || r.origin === 'blender' ? r.origin : 'request'), fake: meta.fake ?? r.fake === true,
  };
}

// ---------- CREATE LANES: names, matching, ranges ----------

/** The lane name CREATE LANES gives a property — the component named only when the actor has two properties of that name. */
export function unrealLaneName(actorLabel: string, p: Pick<UnrealLevelProperty, 'component' | 'name' | 'ambiguous'>, lo: number, hi: number): string {
  return `${actorLabel} › ${p.ambiguous ? `${p.component} › ` : ''}${p.name} [${fmtRangeNumber(lo)}..${fmtRangeNumber(hi)}]`;
}

/** The one actor whose label or name is exactly `label`, else the one that matches loosely (letters and digits); else null. */
export function findUnrealActor(actors: readonly UnrealLevelActor[], label: string): UnrealLevelActor | null {
  const exact = actors.filter((a) => a.label === label || a.name === label);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const n = notchNorm(label);
  if (!n) return null;
  const loose = actors.filter((a) => notchNorm(a.label) === n || notchNorm(a.name) === n);
  return loose.length === 1 ? loose[0] : null;
}

/** The one property with this name (and component, when given), matched loosely; else null. */
export function findUnrealProperty(actor: UnrealLevelActor, name: string, component: string | null = null): UnrealLevelProperty | null {
  const n = notchNorm(name);
  if (!n) return null;
  const hits = actor.properties.filter((p) => notchNorm(p.name) === n && (component === null || notchNorm(p.component) === notchNorm(component)));
  return hits.length === 1 ? hits[0] : null;
}

/** Whether `laneName` names this very property of this actor (an actor label with › > :: or / cannot). */
export function unrealReadsBack(laneName: string, actors: readonly UnrealLevelActor[], actor: UnrealLevelActor, p: UnrealLevelProperty): boolean {
  const back = parseNotchLaneName(laneName);
  if (!back) return false;
  const a = findUnrealActor(actors, back.node);
  if (!a || a.path !== actor.path) return false;
  const q = findUnrealProperty(a, back.property, back.group);
  return !!q && q.component === p.component && q.name === p.name;
}

/** The property a lane name points at in the level, or null. */
export function unrealLaneTarget(laneName: string, actors: readonly UnrealLevelActor[]): { actor: UnrealLevelActor; prop: UnrealLevelProperty } | null {
  const back = parseNotchLaneName(laneName);
  if (!back) return null;
  const actor = findUnrealActor(actors, back.node);
  const prop = actor ? findUnrealProperty(actor, back.property, back.group) : null;
  return actor && prop ? { actor, prop } : null;
}

/**
 * The range CREATE LANES gives a property: Unreal's own slider range; else StruKture Link's suggestion; else 0..1 when
 * the value lies in it (or there is none); else from 0 to a round number about twice the value.
 */
export function unrealSuggestedRange(p: Pick<UnrealLevelProperty, 'lo' | 'hi' | 'suggested' | 'value'>, P: BridgeProduct = UNREAL): { lo: number; hi: number; from: string } {
  if (p.lo != null && p.hi != null && Number.isFinite(p.lo) && Number.isFinite(p.hi) && p.lo !== p.hi) return { lo: p.lo, hi: p.hi, from: `${P.app}'s slider range` };
  if (p.suggested && Number.isFinite(p.suggested[0]) && Number.isFinite(p.suggested[1]) && p.suggested[0] !== p.suggested[1]) return { lo: p.suggested[0], hi: p.suggested[1], from: "StruKture Link's suggestion" };
  const v = p.value;
  if (v == null || !Number.isFinite(v) || (v >= 0 && v <= 1)) return { lo: 0, hi: 1, from: 'default 0..1' };
  return v > 0 ? { lo: 0, hi: niceAbove(2 * v), from: 'around the current value' } : { lo: -niceAbove(-2 * v), hi: 0, from: 'around the current value' };
}

/** The current value on the lane's 0…1 (clamped): where CREATE LANES puts the new lane's one key. */
export function unrealNormalizedValue(p: Pick<UnrealLevelProperty, 'value'>, lo: number, hi: number): number {
  const v = p.value;
  if (v == null || !Number.isFinite(v) || !Number.isFinite(lo) || !Number.isFinite(hi) || hi === lo) return 0;
  return Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
}

export const unrealPickKey = (actor: Pick<UnrealLevelActor, 'path'>, p: Pick<UnrealLevelProperty, 'component' | 'name'>): string => `${actor.path}|${p.component}|${p.name}`;

// ---------- BAKE ----------

/** The baked lanes as the stamps hash them: names (which carry the binding and its range), addresses, defaults, keys, constants, group ranges. */
function stampLanes(feed: LanesFeed, laneIds: readonly string[]): unknown[] {
  return [...new Set(laneIds)].sort().map((id) => {
    const l = feed.lanes.find((x) => x.id === id);
    if (!l) return { id, gone: true };
    const c = l.group ? feed.groups.find((g) => g.id === l.group!.id)?.components.find((x) => x.id === l.group!.componentId) : undefined;
    return { id, storedName: l.storedName, addr: l.addr, smooth: l.smooth, keys: l.keys, constant: l.constant, range: c ? c.authoredRange : null };
  });
}

/**
 * The bake stamp of `laneIds` in a feed body: their names (which carry the binding and its range), addresses, defaults,
 * keys, constants and group ranges, and the song's timing. Moods are left out — a fader ride is performance, not an edit.
 */
export function unrealKeysVersion(feed: LanesFeed, laneIds: readonly string[]): string {
  return 'b' + fnv(JSON.stringify({
    timing: feed.song ? (feed.song.tempoMap ? { tempoMap: feed.song.tempoMap } : { beatDur: feed.song.beatDur }) : null,
    lanes: stampLanes(feed, laneIds),
  }));
}

/** The same lanes without the timing: a song whose analysis is not in memory (not opened this session) is judged by this alone. */
export function unrealLanesKey(feed: LanesFeed, laneIds: readonly string[]): string {
  return 'l' + fnv(JSON.stringify(stampLanes(feed, laneIds)));
}

const PROJECT_LABEL: Record<string, string> = { '23.976': '23.976', '24': '24', '25': '25', '29.97 NDF': '29.97', '29.97 DF': '29.97 DF', '30': '30' };
const EXPLICIT: Record<Exclude<UnrealFpsChoice, 'project'>, UnrealFps> = {
  '23.976': { num: 24000, den: 1001, df: false, label: '23.976' }, '24': { num: 24, den: 1, df: false, label: '24' }, '25': { num: 25, den: 1, df: false, label: '25' },
  '29.97': { num: 30000, den: 1001, df: false, label: '29.97' }, '29.97 DF': { num: 30000, den: 1001, df: true, label: '29.97 DF' }, '30': { num: 30, den: 1, df: false, label: '30' },
  '48': { num: 48, den: 1, df: false, label: '48' }, '50': { num: 50, den: 1, df: false, label: '50' }, '59.94': { num: 60000, den: 1001, df: false, label: '59.94' },
  '60': { num: 60, den: 1, df: false, label: '60' },
};

/** BAKE's frame rate: PROJECT is TIMECODE's rate as a fraction; the others as chosen. */
export function unrealFps(choice: UnrealFpsChoice | string, projectFps: string | undefined): UnrealFps {
  if (choice !== 'project' && choice in EXPLICIT) return { ...EXPLICIT[choice as Exclude<UnrealFpsChoice, 'project'>] };
  const r = fpsRational(projectFps);
  return { num: r.fpsRational[0], den: r.fpsRational[1], df: r.df, label: PROJECT_LABEL[tcFps(projectFps).sel] ?? '30' };
}

/** `29.97 fps (30000/1001)`, `25 fps`. */
export const unrealFpsText = (f: UnrealFps): string => `${f.label} fps${f.den !== 1 ? ` (${f.num}/${f.den})` : ''}`;

/** The Level Sequence's name: letters, digits, - and _ (others become _), at most 64; StruKture_<song> by default. */
export function unrealAssetName(raw: string, songName: string): string {
  const base = (String(raw ?? '').trim() || `StruKture_${songName ?? ''}`).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '');
  return base.slice(0, 64).replace(/_+$/, '') || 'StruKture_Song';
}

/** A bake's error as a share of the property's range. */
export function fmtUnrealError(x: number): string {
  if (!(x > 0)) return '0 %';
  const p = 100 * x;
  if (p < 0.0001) return 'under 0.0001 %';
  if (p < 0.01) return `${p.toFixed(4)} %`;
  return `${p.toFixed(2)} %`;
}

// ---------- the lines the panel, Settings and the tools show ----------

/** Where the bridge listens, in words. */
export function unrealWhere(st: Pick<UnrealBridgeStatus, 'interface' | 'interfaceName'> | null | undefined): string {
  if (!st) return 'this computer';
  if (st.interface === 'all') return 'every adapter';
  if (st.interface === '127.0.0.1') return 'this computer';
  return `${st.interfaceName ?? ''} ${st.interface ?? ''}`.trim() || 'this computer';
}

const heardAgo = (p: UnrealConnection): number => (p.helloAgoSec != null && Number.isFinite(p.helloAgoSec) ? p.helloAgoSec : Infinity);

/**
 * Unreal's own figure in its last hello: how long its game thread had not applied values when it said hello (null when it
 * gave none). The status's appliedAgoMs adds the hello's age to it, so between two hellos a second apart it runs from the
 * plugin's ~16 ms up to ~1 s even while Unreal draws at 60 fps — the strip's 500 ms amber is judged on this instead.
 */
export function unrealHelloAppliedAgoMs(p: Pick<UnrealConnection, 'appliedAgoMs' | 'helloAgoSec'>): number | null {
  if (p.appliedAgoMs == null || !Number.isFinite(p.appliedAgoMs)) return null;
  const age = p.helloAgoSec != null && Number.isFinite(p.helloAgoSec) ? p.helloAgoSec * 1000 : 0;
  return Math.max(0, p.appliedAgoMs - age);
}

/** The connection strip: the first of these that applies. "Not drawing" only for an Unreal that says it applies the lanes and follows. */
export function unrealConnLine(st: UnrealBridgeStatus | null, prefs: Pick<UnrealBridgePrefs, 'on' | 'iface'>, avail: { ok: boolean; reason: string }, P: BridgeProduct = UNREAL): UnrealLine {
  if (!avail.ok) return { text: avail.reason, tone: 'off' };
  if (!prefs.on) return { text: `${P.bridge} off — ${prefs.iface || P.firstNetwork === 'computer' ? 'switch it on' : 'pick the show network and switch it on'} in Settings › ${P.bridge}`, tone: 'off' };
  if (!st) return { text: 'starting…', tone: 'wait' };
  if (!st.running) return { text: `not listening — ${st.error || 'the port did not open'}`, tone: 'bad' };
  const p = st.primary;
  if (!p) return { text: `listening on ${unrealWhere(st)}:${st.port} — waiting for ${P.app}`, tone: 'wait' };
  const age = heardAgo(p);
  if (age > UNREAL_HEARD_SEC) return { text: `"${p.host}" paired — not heard for ${Number.isFinite(age) ? Math.round(age) : Math.round(p.pairedAgoSec || 0)} s`, tone: 'wait' };
  if (st.live && p.live && p.following && (unrealHelloAppliedAgoMs(p) ?? 0) > UNREAL_NOT_DRAWING_MS) return { text: `"${p.host}" connected — not drawing (${P.host} is busy)`, tone: 'wait' };
  return { text: `${p.host} · ${p.project} › ${p.level} · ${P.app} ${p.engine} · StruKture Link ${p.plugin}${p.fake ? ' · TEST CLIENT' : ''}`, tone: 'ok' };
}

/**
 * How long the Unreal that drives the panel has applied none of the lanes while it follows (ms) — its hello says it is
 * not live, it holds its pose — or null when it applies them or does not follow (that is "not following"). The shortest of
 * its last apply's age, the time since it paired, and `liveForMs`: how long TEST LIVE has been on (a hello from before
 * TEST LIVE went on says nothing about now).
 */
export function unrealIdleMs(p: Pick<UnrealConnection, 'live' | 'following' | 'appliedAgoMs' | 'pairedAgoSec'>, liveForMs = Infinity): number | null {
  if (p.live || !p.following) return null;
  const applied = p.appliedAgoMs != null && Number.isFinite(p.appliedAgoMs) ? p.appliedAgoMs : Infinity;
  const paired = Number.isFinite(p.pairedAgoSec) ? p.pairedAgoSec * 1000 : Infinity;
  return Math.max(0, Math.min(applied, paired, liveForMs));
}

/**
 * Why a following Unreal applies nothing, as far as StruKture's side tells: no song open; the lanes of the song that plays
 * not with the bridge (over 4 MB as JSON, or still on their way — a keys body plays only under a transport of its own
 * song); else its own (StruKture Link holds its pose: no clock sample yet, or a setting of its own).
 */
export type UnrealIdleWhy = 'no-song' | 'lanes' | 'unreal';
export function unrealIdleWhy(st: { lanes?: Pick<UnrealBridgeStatus['lanes'], 'song'> | null; transport?: Pick<UnrealBridgeStatus['transport'], 'song'> | null }): UnrealIdleWhy {
  const song = st.transport?.song ?? '';
  if (!song) return 'no-song';
  return (st.lanes?.song ?? '') !== song ? 'lanes' : 'unreal';
}
const idleClause = (why: UnrealIdleWhy, P: BridgeProduct): string => (why === 'no-song' ? 'no song is open in StruKture'
  : why === 'lanes' ? 'the lanes of the song that plays are not with it (over 4 MB as JSON, or still on their way)'
    : `StruKture Link holds its pose — look at it in ${P.app}`);

/** The Unreal's name as the TEST LIVE line and its LOG line say it: a test client is named one. */
export const unrealWho = (p: Pick<UnrealConnection, 'host' | 'fake'>): string => (p.fake ? `${p.host} (TEST CLIENT — moves nothing)` : p.host);

/** The LOG line of a following Unreal that applies nothing (said once a stretch; unrealStore). */
export function unrealIdleLogLine(st: UnrealBridgeStatus, p: UnrealConnection, P: BridgeProduct = UNREAL): string {
  return `TEST LIVE — "${unrealWho(p)}" follows but applies none of the lanes: ${idleClause(unrealIdleWhy(st), P)}`;
}

/** In sync within a frame; within three, close; else off. */
export function unrealSyncTone(errMs: number, fps: number | null | undefined): UnrealTone {
  const frame = 1000 / (fps || 60);
  const e = Math.abs(errMs);
  return e <= frame ? 'ok' : e <= 3 * frame ? 'wait' : 'bad';
}

/**
 * TEST LIVE's line: what Unreal reports once a second while it applies the lanes. Follow off comes before "not drawing": a
 * plugin that does not follow applies nothing, so its game thread's last apply only grows older — that is not a busy editor.
 * "Not drawing" is said only of an Unreal whose hello says it applies the lanes (`live`), as the host's own LOG event is;
 * one that follows but says it is not live "applies none of the lanes", with why as far as StruKture can tell. A test
 * client is named one. `liveForMs`: how long TEST LIVE has been on (unrealStore). `gone` (Blender): how many of the lanes it had linked
 * it cannot find now (the store's missingLanes) — the program itself also counts lanes named for another one.
 */
export function unrealLiveLine(st: UnrealBridgeStatus | null, live: boolean, liveForMs = Infinity, P: BridgeProduct = UNREAL, gone?: number): UnrealLine {
  if (!live) return { text: 'TEST LIVE off', tone: 'off' };
  if (!st?.running) return { text: 'the bridge is not listening', tone: 'bad' };
  const p = st.primary;
  if (!p) return { text: `waiting for ${P.app} on ${unrealWhere(st)}:${st.port}`, tone: 'wait' };
  const age = heardAgo(p);
  if (age > UNREAL_HEARD_SEC) return { text: `waiting for ${P.app} — last heard ${Number.isFinite(age) ? Math.round(age) : '?'} s ago`, tone: 'wait' };
  const who = unrealWho(p);
  if (!p.following) return { text: `${who} · not following — ${P.followOff}`, tone: 'wait' };
  if (p.live && (p.appliedAgoMs ?? 0) > UNREAL_LIVE_NOT_DRAWING_MS) return { text: `${who} · not drawing for ${Math.round((p.appliedAgoMs ?? 0) / 1000)} s — ${P.busyWhy}`, tone: 'bad' };
  const idle = unrealIdleMs(p, liveForMs);
  if (idle != null && idle > UNREAL_LIVE_NOT_DRAWING_MS) return { text: `${who} · applies none of the lanes${Number.isFinite(idle) ? ` for ${Math.round(idle / 1000)} s` : ''} — ${idleClause(unrealIdleWhy(st), P)}`, tone: 'bad' };
  const missing = gone ?? p.missing?.length ?? 0;
  const applied = p.applied ?? 0;
  const text = `${who} · ${applied} lane${applied === 1 ? '' : 's'} applied${missing ? ` · ${missing} missing` : ''} · ${p.fps != null ? p.fps.toFixed(0) : '?'} fps · FEED ${p.feedErrMs != null ? p.feedErrMs.toFixed(1) : '—'} ms · APPLIED ${p.appliedErrMs == null ? '—' : `${p.appliedErrMs.toFixed(1)} ms`}${st.transport?.playing ? '' : ' · paused with StruKture'}`;
  let tone = unrealSyncTone(p.appliedErrMs ?? 0, p.fps);
  if (missing > 0 && tone === 'ok') tone = 'wait';
  return { text, tone };
}

/** How far the clock offset of the Unreal that drives the panel moved (max − min, ms) over the last `overSec` (unrealLink). */
export interface UnrealClockDrift { ms: number; overSec: number }
/** under this much offset history the drift is still being measured */
export const UNREAL_DRIFT_MIN_SEC = 5;

const fmtClockMs = (v: number): string => (v < 10 ? v.toFixed(2) : v.toFixed(1));

/**
 * The CLOCK cell [0.41.0]: how well the bridge maps the Unreal computer's clock onto this one's — the best round trip
 * (the client's fit: the mapping is within half of it) and how far the offset moved over the last minute. Never the
 * offset itself: its size is only where each computer's clock started (Unreal's FPlatformTime has a 2^24 s base), so it
 * says nothing about sync; unreal_status keeps it for diagnosis. The tone is the round trip's: a drift of a few ms a
 * minute between two computers is normal (the client measures again every second).
 */
export function unrealClock(conn: Pick<UnrealConnection, 'clock'> | null | undefined, drift: UnrealClockDrift | null = null): UnrealLine {
  const c = conn?.clock;
  if (!c || !(c.samples > 0)) return { text: 'CLOCK not measured yet', tone: 'wait' };
  const rtt = Number.isFinite(c.rttMs) ? Math.max(0, c.rttMs) : 0;
  const d = drift && drift.overSec >= UNREAL_DRIFT_MIN_SEC && Number.isFinite(drift.ms) ? `drift ${fmtClockMs(Math.max(0, drift.ms))} ms in ${Math.round(drift.overSec)} s` : 'drift measuring';
  return { text: `CLOCK RTT ${fmtClockMs(rtt)} ms · ${d}`, tone: rtt <= 5 ? 'ok' : rtt <= 20 ? 'wait' : 'bad' };
}

/** A good bake's report lines: the head, how it compares with what StruKture plays, each lane, each skip, the audio. */
export function unrealBakeLines(r: UnrealBakeReportRead, ctx: { laneName(id: string): string | null; fpsText: string; moodsWereUp: boolean; gap: { worst: number; clampLanes: number } | null }, P: BridgeProduct = UNREAL): string[] {
  const n = r.lanes.length;
  const keys = r.lanes.reduce((s, l) => s + l.unrealKeys, 0);
  const sc = r.selfCheck;
  const ref = sc.reference === 'keysMoodBaked' ? 'the mood-baked keys' : 'the keys';
  const lines = [`${r.assetPath} — ${n} lane${n === 1 ? '' : 's'} baked as ${keys} keys at ${ctx.fpsText}, starting ${r.startTimecode}; ${P.app}'s self-check against ${ref}: worst ${fmtUnrealError(sc.maxError)} over ${sc.frames} frames — ${sc.passed ? 'passed' : 'FAILED'}${r.moods === 'baked' ? '; the moods that are up included' : ''}`];
  const g = ctx.gap;
  lines.push(g
    ? `against what StruKture plays: up to ${fmtUnrealError(sc.maxError + g.worst)} — the moods clamp in ${g.clampLanes} lane${g.clampLanes === 1 ? '' : 's'}, where the mood-baked keys are ${fmtUnrealError(g.worst)} from playback`
    : 'against what StruKture plays: the same (no mood clamps inside a segment)');
  for (const l of r.lanes) lines.push(`${ctx.laneName(l.laneId) ?? l.target}: ${l.laneKeys} → ${l.unrealKeys} keys, worst ${fmtUnrealError(l.maxError)}`);
  for (const s of r.skipped) lines.push(`${ctx.laneName(s.laneId) ?? s.lane}: not baked — ${s.why}`);
  lines.push(r.audio.included ? `the song's audio: ${r.audio.assetPath}` : `no audio${r.audio.why ? `: ${r.audio.why}` : ''}`);
  if (ctx.moodsWereUp && r.moods !== 'baked') lines.push(`${P.app} baked the keys without the moods — its StruKture Link does not read them yet`);
  return lines;
}

/** Why Unreal did not bake, in words. */
export function unrealFailText(r: Pick<UnrealBakeReportRead, 'code' | 'message'>, P: BridgeProduct = UNREAL): string {
  switch (r.code) {
    case 'exists': return P.key === 'unreal' ? 'a Level Sequence of that name exists' : 'the linked values have keyframes already';
    case 'cancelled': return 'cancelled';
    case 'no-lanes': return `${P.app} binds no lane of this song`;
    case 'stale-lanes': return `${P.app} did not have these lanes yet — BAKE again in a moment`;
    case 'no-level': return `${P.app} has no ${P.place} open`;
    case 'busy': return `${P.app} is baking already`;
    case 'audio-failed': return `the song's audio did not import${r.message ? `: ${r.message}` : ''}`;
    default: return r.message || `${P.app} could not bake`;
  }
}

/** Why StruKture refused a connection, in words (the last refusal in the panel and Settings). */
export function unrealRefusalText(code: string, P: BridgeProduct = UNREAL): string {
  switch (code) {
    case 'auth': return `wrong bridge token (copy it again from Settings › ${P.bridge})`;
    case 'auth-timeout': return 'it did not finish pairing within 4 s';
    case 'auth-wait': return 'too many wrong tokens — it waits 60 s';
    case 'auth-network': return 'it is not on the show network (Allow routed computers is off)';
    case 'version': return 'its StruKture Link speaks another version of the bridge (update StruKture or the plugin)';
    case 'busy': return `eight ${P.app} computers are watching already`;
    case 'too-big': return 'it sent a line over 4 MB';
    case 'bad-json': return "it sent something that is not the bridge's JSON";
    default: return code ? `refused (${code})` : 'refused';
  }
}

/** `14:02` for today, else `2026-10-20` (local time). */
export function unrealStampAt(iso: string, nowMs = Date.now()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const n = new Date(nowMs);
  const p2 = (v: number) => String(v).padStart(2, '0');
  if (d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate()) return `${p2(d.getHours())}:${p2(d.getMinutes())}`;
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
}
