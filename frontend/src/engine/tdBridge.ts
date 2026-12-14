/**
 * TOUCHDESIGNER BRIDGE — the pure model: what a song keeps (its scene COMP, its target, the bindings, the last bake's
 * stamp), lane names that bind by themselves, where a binding's operator is, the scene's state and the bake version.
 * No store, no network: tdStore.ts acts on it; the project saves the record with the song.
 *
 * A lane named `<op> › <par> [lo..hi]` binds by its name: `<op>` an absolute path or a name under the song's target COMP.
 * So does the short form CREATE LANES gives now, `<scene COMP name> › <par>` or `<scene COMP name> › <path under it> ›
 * <par>` (resolveTdLaneName); CREATE LANES also stores the binding on the lane. A saved binding (LINK) beats the name.
 */
import type { Song } from '@/store/app';
import { trackLabel, type KfGroup, type KfTrack, type ParameterGroup } from './state';
import { groupName, groupTree, type KfGroupItem } from './kfGroups';
import { tcOffsetSec, tcRanges } from './tcFollow';
import { ltcRate } from './ltcGen';
import { tcFps } from '@/time/smpte';
import type { EvalSnapshot } from './parameterEvaluation';
import { fmtRangeNumber } from './notchBridge';
import { fnv1a } from './disguiseBridge';
import type { TdGpuSceneState, TdInspect, TdPar, TdParKind, TdSceneLayout, TdSceneSummary, TdStatus } from './tdProtocol';

export interface TdBinding {
  /** a LINKed binding's id, or `name:<laneId>` for one made from the lane's name */
  id: string;
  laneId: string;
  /** the operator: an absolute path, or a name under the song's target */
  op: string;
  /** the parameter's name (`tx`, `display`) */
  par: string;
  kind: TdParKind;
  /** the lane's 0 and 1 in the parameter's units (a menu: its entries; a toggle: 0 and 1) */
  lo: number;
  hi: number;
  /** a menu's entry names, as TouchDesigner listed them when it was linked */
  menu?: string[];
}

/** The last bake StruKture made of the song: what TouchDesigner was sent and whether its read-back matched. */
export interface TdBakeStamp {
  /** tdBakeVersion of what was baked */
  version: string;
  at: string;
  channels: number;
  keys: number;
  worstError: number;
  startTc: string;
  /** TouchDesigner's own values, read back at the frames, matched the lanes within TD_TARGET — and no bound lane was left
   *  out (a bake with `leftOut` is never verified) */
  verified: boolean;
  /** bound lanes the scene in TouchDesigner does not have, and why: the scene is INCOMPLETE until they bake */
  leftOut?: { lane: string; reason: string }[];
  /** the scene's channels by id → the lane each one plays (to name what TouchDesigner reports missing) */
  lanes?: Record<string, string>;
}

/** A song's TOUCHDESIGNER BRIDGE record (saved with the project, additive under schema 11). */
export interface TdSongRecord {
  /** the scene COMP in TouchDesigner that shows the song (its look) */
  sceneComp?: string;
  /** when the scene COMP was given (ISO): by StruKture (its clock), or — `sceneAssignedBy` 'td' — in TouchDesigner (its
   *  clock), StruKture taking it from the component's set list. Shown, never compared: the two clocks need not agree. */
  sceneAssignedAt?: string;
  sceneAssignedBy?: 'td';
  /** the last assignment made in TouchDesigner StruKture took (`<its assignedAt>|<its COMP>`): never taken again, an undo
   *  included — and when StruKture no longer shows it, TouchDesigner is told to drop it. Kept out of undo. */
  tdSeen?: string;
  /** the COMP bare operator names in lane names are under */
  target?: string;
  bindings: TdBinding[];
  /** song seconds the scene's thumbnail is grabbed at */
  thumbAt?: number;
  bake?: TdBakeStamp;
}

const KINDS: readonly TdParKind[] = ['float', 'int', 'toggle', 'menu'];
const isStr = (v: unknown): v is string => typeof v === 'string';
const fin = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/**
 * A record as a file holds it, made safe: bindings whose lane is gone, malformed fields and a malformed stamp are
 * dropped; one binding per lane and one lane per parameter (the first wins). undefined when nothing is left.
 */
export function sanitizeTdRecord(raw: unknown, tracks: readonly KfTrack[]): TdSongRecord | undefined {
  const r = obj(raw);
  if (!Object.keys(r).length) return undefined;
  const have = new Set(tracks.map((t) => t.id));
  const out: TdSongRecord = { bindings: [] };
  if (isStr(r.sceneComp) && r.sceneComp) out.sceneComp = r.sceneComp;
  if (isStr(r.sceneAssignedAt) && Number.isFinite(Date.parse(r.sceneAssignedAt))) {
    out.sceneAssignedAt = r.sceneAssignedAt;
    if (r.sceneAssignedBy === 'td') out.sceneAssignedBy = 'td';
  }
  if (isStr(r.tdSeen) && r.tdSeen) out.tdSeen = r.tdSeen;
  if (isStr(r.target) && r.target) out.target = r.target;
  const lanes = new Set<string>(), pars = new Set<string>();
  for (const b0 of arr(r.bindings)) {
    const b = obj(b0);
    if (!isStr(b.id) || !b.id || !isStr(b.laneId) || !have.has(b.laneId) || !isStr(b.op) || !b.op || !isStr(b.par) || !b.par) continue;
    if (!KINDS.includes(b.kind as TdParKind)) continue;
    const lo = fin(b.lo), hi = fin(b.hi);
    if (lo === null || hi === null) continue;
    const menu = b.kind === 'menu' ? arr(b.menu) : [];
    if (b.kind === 'menu' && (!menu.length || !menu.every(isStr))) continue;
    const parKey = `${b.op}\u0000${b.par}`;
    if (lanes.has(b.laneId) || pars.has(parKey)) continue;
    lanes.add(b.laneId); pars.add(parKey);
    out.bindings.push({ id: b.id, laneId: b.laneId, op: b.op, par: b.par, kind: b.kind as TdParKind, lo, hi, ...(b.kind === 'menu' ? { menu: menu as string[] } : {}) });
  }
  const thumbAt = fin(r.thumbAt);
  if (thumbAt !== null && thumbAt >= 0) out.thumbAt = thumbAt;
  const k = obj(r.bake);
  if (isStr(k.version) && isStr(k.at) && isStr(k.startTc) && typeof k.verified === 'boolean') {
    out.bake = { version: k.version, at: k.at, channels: fin(k.channels) ?? 0, keys: fin(k.keys) ?? 0, worstError: fin(k.worstError) ?? 0, startTc: k.startTc, verified: k.verified };
    const left = arr(k.leftOut).map(obj).filter((x) => isStr(x.lane) && isStr(x.reason)).map((x) => ({ lane: x.lane as string, reason: x.reason as string }));
    if (left.length) { out.bake.leftOut = left; out.bake.verified = false; }
    const lanes = Object.entries(obj(k.lanes)).filter(([c, l]) => /^c\d+$/.test(c) && isStr(l));
    if (lanes.length) out.bake.lanes = Object.fromEntries(lanes) as Record<string, string>;
  }
  if (!out.sceneComp && !out.sceneAssignedAt && !out.tdSeen && !out.target && !out.bindings.length && out.thumbAt === undefined && !out.bake) return undefined;
  return out;
}

// ---------- lane names ----------

/** The long lane name CREATE LANES gave a parameter before the short form (tdShortLaneName): `<op> › <par> [lo..hi]`. */
export function tdLaneName(op: string, par: string, lo: number, hi: number): string {
  return `${op} › ${par} [${fmtRangeNumber(lo)}..${fmtRangeNumber(hi)}]`;
}

/** as parseNotchLaneName reads a range suffix */
const RANGE_SUFFIX = /\s*\[\s*([-+]?[\d.eE+-]+)\s*(?:\.\.|,|to)\s*([-+]?[\d.eE+-]+)\s*\]\s*$/;
/** only ' › ' and ' > ' separate: an operator path keeps its '/' */
const SEPARATOR = /\s+[›>]\s+/;

/** a lane name's parts between ' › ' (or ' > ') and its optional `[lo..hi]` */
function splitTdLaneName(name: string): { parts: string[]; range: [number, number] | null } {
  let range: [number, number] | null = null;
  let base = name;
  const m = RANGE_SUFFIX.exec(name);
  if (m) {
    const num = (s: string) => (/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(s) ? Number(s) : NaN);
    const lo = num(m[1]), hi = num(m[2]);
    if (Number.isFinite(lo) && Number.isFinite(hi)) { range = [lo, hi]; base = name.slice(0, m.index); }
  }
  return { parts: ` ${base.trim()} `.split(SEPARATOR).map((s) => s.trim()), range };
}

/** `<op> › <par>` with an optional `[lo..hi]`; null when the name is anything else (exactly two parts). */
export function parseTdLaneName(name: string): { op: string; par: string; range: [number, number] | null } | null {
  const { parts, range } = splitTdLaneName(name);
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  return { op: parts[0], par: parts[1], range };
}

/** The parameter a lane name ends with (its last part), the whole name when it has no parts. */
export function tdLaneParWord(name: string): string {
  const { parts } = splitTdLaneName(name);
  return parts.length >= 2 && parts[parts.length - 1] ? parts[parts.length - 1] : name.trim();
}

/** a path without its trailing '/' ('/' stays) */
const trimPath = (p: string) => p.trim().replace(/\/+$/, '') || '/';
/** an operator's own name: the last part of its path */
const opName = (p: string) => trimPath(p).split('/').pop() || p;
export { opName as tdOpName };

/** A lane name's first part when it has parts (`<first> › …`), else null. */
export function tdLaneNameHead(name: string): string | null {
  const { parts } = splitTdLaneName(name);
  return parts.length >= 2 && parts[0] ? parts[0] : null;
}

/**
 * Where a lane's name points, or null when it names nothing:
 * - the short form CREATE LANES gives — `<scene COMP name> › <par>` (the song's scene COMP) or `<scene COMP name> ›
 *   <path under it> › <par>` (an operator inside it), the first part the scene COMP's own name;
 * - the long form — `<op> › <par>`, `<op>` an absolute path or a name under the song's TARGET.
 * Both with an optional `[lo..hi]`. A first part that is the scene COMP's own name reads as the short form.
 */
export function resolveTdLaneName(name: string, sceneComp: string | null | undefined, target: string | null | undefined): { path: string; par: string; range: [number, number] | null } | null {
  const { parts, range } = splitTdLaneName(name);
  if (parts.length < 2 || parts.some((x) => !x)) return null;
  const par = parts[parts.length - 1];
  const sc = sceneComp && sceneComp.trim().startsWith('/') ? trimPath(sceneComp) : null;
  if (sc && sc !== '/' && parts[0] === opName(sc)) {
    const mid = parts.slice(1, -1).map((x) => x.replace(/^\/+|\/+$/g, '')).filter(Boolean);
    return { path: mid.length ? `${sc}/${mid.join('/')}` : sc, par, range };
  }
  if (parts.length !== 2) return null;
  const path = resolveOpPath(parts[0], target ?? null);
  return path ? { path, par, range } : null;
}

/**
 * The short name CREATE LANES and SHORTEN LANE NAMES give a lane: `<scene COMP name> › <par label>` for a parameter of
 * the song's scene COMP, `<scene COMP name> › <path under it> › <par label>` for one of an operator inside it — never an
 * absolute path, never a range (the lane's binding is stored on it). An operator outside the scene COMP goes by its path
 * under the TARGET (the target itself by its own name), else by its own name.
 */
export function tdShortLaneName(op: string, parLabel: string, sceneComp: string | null | undefined, target: string | null | undefined): string {
  const path = trimPath(op);
  const sc = sceneComp && sceneComp.trim().startsWith('/') ? trimPath(sceneComp) : null;
  if (sc && sc !== '/' && path === sc) return `${opName(sc)} › ${parLabel}`;
  if (sc && sc !== '/' && path.startsWith(`${sc}/`)) return `${opName(sc)} › ${path.slice(sc.length + 1)} › ${parLabel}`;
  const t = target && target.trim().startsWith('/') ? trimPath(target) : null;
  if (t && path === t) return `${opName(t)} › ${parLabel}`;
  if (t && path.startsWith(`${t === '/' ? '' : t}/`)) return `${path.slice(t === '/' ? 1 : t.length + 1)} › ${parLabel}`;
  return `${opName(path)} › ${parLabel}`;
}

/**
 * The label a short lane name gives a parameter: its label as TouchDesigner shows it, with its name after it when
 * another parameter of the operator has the same label (Translate (tx), Translate (ty)) or the label would read as a
 * separator or a range.
 */
export function tdParLabel(p: Pick<TdPar, 'name' | 'label'>, pars: readonly Pick<TdPar, 'name' | 'label'>[]): string {
  const label = (p.label || '').trim();
  if (!label || /[›>[\]]/.test(label)) return p.name;
  const low = label.toLowerCase();
  return pars.filter((x) => (x.label || '').trim().toLowerCase() === low).length > 1 ? `${label} (${p.name})` : label;
}

/**
 * Where an operator is: an absolute path as it is; a bare name is the target itself when it is the target's own name,
 * else under the target. null for a bare name without a target.
 */
export function resolveOpPath(op: string, target: string | null): string | null {
  const o = op.trim();
  if (o.startsWith('/')) return o;
  if (!target) return null;
  const t = target.replace(/\/+$/, '') || '/';
  if (o === (t.split('/').pop() ?? '')) return t;
  return `${t === '/' ? '' : t}/${o}`;
}

// ---------- bindings ----------

/** A lane of `lanes` by its id, named as the app shows it (trackLabel); its id when it is not there. */
export function tdLaneLabel(lanes: readonly KfTrack[], laneId: string): string {
  const i = lanes.findIndex((t) => t.id === laneId);
  return i < 0 ? laneId : trackLabel(lanes[i], i);
}

/**
 * The layout a bake sends with its scene: the KEYFRAMES group tree (kfGroups.groupTree) and the bound lanes' order,
 * names and colours as KEYFRAMES shows them. `channels` maps each channel id (c<n>) to its lane id and the name the bake
 * gave it; only those lanes are listed, with every group on the path to one of them. `order` counts KEYFRAMES' rows top
 * to bottom over the whole tree (a group's header, then what is in it), so siblings sort by it.
 */
export function tdSceneLayout(
  tracks: readonly KfTrack[], groups: readonly KfGroup[], params: readonly ParameterGroup[],
  channels: readonly { id: string; laneId: string; name: string }[],
): TdSceneLayout {
  const tree = groupTree(tracks, groups, params);
  const order = new Map<string, number>();
  let row = 0;
  const walk = (items: readonly KfGroupItem[]) => {
    for (const it of items) {
      if (it.kind === 'group') { order.set(`g:${it.group.id}`, row++); walk(it.children); } else for (const id of it.ids) order.set(`l:${id}`, row++);
    }
  };
  walk(tree.items);
  const byId = new Map(tracks.map((t) => [t.id, t]));
  const lanes: TdSceneLayout['lanes'] = channels.map((c) => ({
    channel: c.id, laneId: c.laneId, name: c.name, color: byId.get(c.laneId)?.color || null, group: tree.laneGroup.get(c.laneId) ?? null, order: order.get(`l:${c.laneId}`) ?? row,
  }));
  const wanted = new Set<string>();
  for (const l of lanes) for (let g = l.group; g && !wanted.has(g); g = tree.groups.get(g)?.parent ?? null) wanted.add(g);
  const out: TdSceneLayout['groups'] = [];
  for (const [id, placed] of tree.groups) {
    if (!wanted.has(id)) continue;
    const g = placed.item.group;
    out.push({ id, name: groupName(g), color: g.color || null, parent: placed.parent, order: order.get(`g:${id}`) ?? row, collapsed: !!g.collapsed });
  }
  return { groups: out.sort((a, b) => a.order - b.order), lanes: lanes.sort((a, b) => a.order - b.order) };
}

export interface TdResolvedBinding {
  binding: TdBinding;
  lane: KfTrack;
  /** the lane as the app shows it (trackLabel: "Track N" for one never named) — what the bridge lists, logs and bakes it as */
  label: string;
  from: 'saved' | 'name';
  /** known wrong from what TouchDesigner listed (nothing is known before it was inspected); `menu`: a menu whose entries
   *  are not the ones it was LINKed with */
  problem?: 'no-op' | 'no-par' | 'not-drivable' | 'kind' | 'menu';
  /** a lane bound by a name that reads two ways — `<name> › <par>` with <name> the scene COMP's own name and an
   *  operator of that name under the TARGET that TouchDesigner listed: it binds under the TARGET, as such a name did
   *  before the short names; `alt` is the scene COMP reading it does not take (LINK the lane to choose) */
  alt?: string;
}

/** a parameter of an inspected operator by its name, else its label (letters as written, then any case) */
function findPar(inspect: TdInspect, par: string): TdPar | undefined {
  const low = par.toLowerCase();
  // a short name's "Translate (tx)": the parameter named in the brackets
  const named = /\(([A-Za-z_][A-Za-z0-9_]*)\)\s*$/.exec(par)?.[1];
  return inspect.pars.find((p) => p.name === par) ?? inspect.pars.find((p) => p.label === par)
    ?? inspect.pars.find((p) => p.name.toLowerCase() === low) ?? inspect.pars.find((p) => p.label.toLowerCase() === low)
    ?? (named ? inspect.pars.find((p) => p.name === named) : undefined);
}

/** Is the operator known to be missing: its parent was inspected and does not list it? */
function knownMissing(path: string, inspects: ReadonlyMap<string, TdInspect>): boolean {
  const parent = path.slice(0, path.lastIndexOf('/')) || '/';
  const p = inspects.get(parent);
  return !!p && !p.children.some((c) => c.path === path);
}

/**
 * Every lane's binding: a saved one (LINK) wins; otherwise a lane named `<op> › <par>` binds to that parameter, its
 * kind and range from what TouchDesigner listed (the name's range, else the parameter's slider range). `unmatched`:
 * lanes that bind to nothing — no TouchDesigner name, or a bare name without a target — by their display names
 * (trackLabel). A lane named for an operator TouchDesigner does not have binds with the problem `no-op`. Problems are
 * only those known from the inspected operators.
 */
export function resolveTdBindings(record: TdSongRecord | undefined, lanes: readonly KfTrack[], inspects: ReadonlyMap<string, TdInspect>): { rows: TdResolvedBinding[]; unmatched: string[] } {
  const rows: TdResolvedBinding[] = [];
  const unmatched: string[] = [];
  const target = record?.target ?? null;
  const byLane = new Map((record?.bindings ?? []).map((b) => [b.laneId, b]));
  for (const [i, lane] of lanes.entries()) {
    const label = trackLabel(lane, i);
    const saved = byLane.get(lane.id);
    if (saved) {
      const path = resolveOpPath(saved.op, target) ?? saved.op;
      const inspect = inspects.get(path);
      const row: TdResolvedBinding = { binding: saved, lane, label, from: 'saved' };
      if (!inspect) { if (knownMissing(path, inspects)) row.problem = 'no-op'; rows.push(row); continue; }
      const par = findPar(inspect, saved.par);
      if (!par) row.problem = 'no-par';
      else if (!par.drivable || !par.kind) row.problem = 'not-drivable';
      else if (par.kind !== saved.kind) row.problem = 'kind';
      else if (saved.kind === 'menu' && par.menuNames && (saved.menu ?? []).join('\u0000') !== par.menuNames.join('\u0000')) row.problem = 'menu';
      rows.push(row);
      continue;
    }
    let p = resolveTdLaneName(lane.name, record?.sceneComp, target);
    // `<name> › <par>` where <name> is the scene COMP's own name and an operator under the TARGET too: the TARGET's, as
    // before the short names, when TouchDesigner listed it — said, not silent
    let alt: string | undefined;
    const two = parseTdLaneName(lane.name);
    const sc = record?.sceneComp?.trim().startsWith('/') ? trimPath(record.sceneComp) : null;
    if (p && two && sc && !two.op.startsWith('/') && two.op === opName(sc)) {
      const long = resolveOpPath(two.op, target);
      if (long && trimPath(long) !== trimPath(p.path) && inspects.has(trimPath(long))) { alt = p.path; p = { ...p, path: trimPath(long) }; }
    }
    const path = p?.path ?? null;
    if (!p || !path) { unmatched.push(label); continue; }
    const inspect = inspects.get(path);
    // named for an operator TouchDesigner does not have: still the lane's binding, a problem (the bake leaves it out and says so)
    const gone = !inspect && knownMissing(path, inspects);
    const par = inspect ? findPar(inspect, p.par) : undefined;
    const kind: TdParKind = par?.kind ?? 'float';
    const [dLo, dHi] = par ? (kind === 'toggle' ? [0, 1] : kind === 'menu' ? [0, Math.max(0, (par.menuNames?.length ?? 1) - 1)] : [par.normMin, par.normMax]) : [0, 1];
    const binding: TdBinding = {
      id: `name:${lane.id}`, laneId: lane.id, op: path, par: par?.name ?? p.par, kind,
      lo: p.range?.[0] ?? dLo, hi: p.range?.[1] ?? dHi, ...(kind === 'menu' && par?.menuNames ? { menu: [...par.menuNames] } : {}),
    };
    const row: TdResolvedBinding = { binding, lane, label, from: 'name', ...(alt ? { alt } : {}) };
    if (gone) row.problem = 'no-op';
    else if (inspect && !par) row.problem = 'no-par';
    else if (par && (!par.drivable || !par.kind)) row.problem = 'not-drivable';
    rows.push(row);
  }
  return { rows, unmatched };
}

/** Is the operator at `path` the COMP `comp` or inside it? */
export function tdInsideComp(path: string, comp: string): boolean {
  const p = trimPath(path), c = trimPath(comp);
  return p === c || p.startsWith(c === '/' ? '/' : `${c}/`);
}

/** a binding a re-point stores (tdStore gives it its id) */
export type TdRepointBinding = Omit<TdBinding, 'id'>;

/**
 * What giving a song another scene COMP does to its lanes (tdRepointPlan): each lane bound to the old scene COMP or an
 * operator inside it moves to the same path under the new one — `checked` when TouchDesigner listed the parameter there,
 * unchecked when it was not asked (it did not answer) — or is `left` on the old one, with why, when TouchDesigner says
 * the parameter is not there. `rename`: the lane's new name (only a name StruKture gave: the short form, or the long one
 * with the path, follows the new scene COMP); `bind`: the binding to store (a lane bound by its name gets one when its
 * name cannot say where it now points, or to stay where it was).
 */
export interface TdRepointPlan {
  from: string;
  to: string;
  moves: { laneId: string; label: string; from: string; to: string; par: string; checked: boolean; rename?: string; bind?: TdRepointBinding }[];
  left: { laneId: string; label: string; op: string; par: string; reason: string; rename?: string; bind?: TdRepointBinding }[];
  /** the TARGET, when it is the old scene COMP or inside it: moved to the same path under the new one (`checked` when
   *  TouchDesigner listed it), or kept where it is (`reason`: TouchDesigner has no operator there) */
  target?: { from: string; to: string; checked: boolean; reason?: string };
}

/** a lane name's `[lo..hi]` as written, '' when it has none */
function rangeSuffix(name: string): string {
  const m = RANGE_SUFFIX.exec(name);
  return m && splitTdLaneName(name).range ? name.slice(m.index) : '';
}

/**
 * The name a lane StruKture named takes when its operator moves from `oldPath` (inside the scene COMP `from`) to
 * `newPath` (inside `to`): the short form `<from name> › <path under it> › <par>` takes the new scene COMP's name, the
 * long form `<oldPath> › <par>` the new path. null for a name of its own (a hand-made name keeps it), or when it would
 * not change.
 */
export function tdRepointName(name: string, from: string, to: string, oldPath: string, newPath: string): string | null {
  const { parts } = splitTdLaneName(name);
  if (parts.length < 2 || parts.some((x) => !x)) return null;
  const f = trimPath(from), o = trimPath(oldPath);
  const rel = o === f ? '' : o.slice(f.length + 1);
  const suffix = rangeSuffix(name) ? ` ${rangeSuffix(name).trim()}` : '';
  let out: string | null = null;
  if (parts[0] === opName(f) && parts.slice(1, -1).map((x) => x.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/') === rel) {
    out = `${[opName(trimPath(to)), ...parts.slice(1)].join(' › ')}${suffix}`;
  } else if (parts.length === 2 && parts[0].startsWith('/') && trimPath(parts[0]) === o) {
    out = `${trimPath(newPath)} › ${parts[1]}${suffix}`;
  }
  return out && out !== name ? out : null;
}

/**
 * Re-point the song's lanes from the scene COMP `from` to `to` (TdRepointPlan). `inspects`: what TouchDesigner listed,
 * read for the new paths just before; `missing`: paths it said it does not have. A lane whose operator is outside
 * `from` is not touched. Nothing moves when either COMP is the root or they are the same.
 */
export function tdRepointPlan(record: TdSongRecord | undefined, lanes: readonly KfTrack[], from: string, to: string, inspects: ReadonlyMap<string, TdInspect>, missing: ReadonlySet<string>): TdRepointPlan {
  const out: TdRepointPlan = { from: trimPath(from), to: trimPath(to), moves: [], left: [] };
  if (!record || !out.from.startsWith('/') || !out.to.startsWith('/') || out.from === '/' || out.to === '/' || out.from === out.to) return out;
  const target = record.target ?? null;
  // a TARGET in the old scene COMP moves with it: lanes bound by a name under it follow by themselves
  let targetMoves = false;
  const t0 = target?.trim().startsWith('/') ? trimPath(target) : null;
  if (t0 && tdInsideComp(t0, out.from)) {
    const dest = out.to + t0.slice(out.from.length);
    if (missing.has(dest)) out.target = { from: t0, to: dest, checked: true, reason: `TouchDesigner has no operator ${dest}` };
    else { out.target = { from: t0, to: dest, checked: !!inspects.get(dest) }; targetMoves = true; }
  }
  for (const row of resolveTdBindings(record, lanes, inspects).rows) {
    const path = trimPath(resolveOpPath(row.binding.op, target) ?? row.binding.op);
    if (!path.startsWith('/') || !tdInsideComp(path, out.from)) continue;
    const dest = out.to + path.slice(out.from.length);
    const b = row.binding;
    // what TouchDesigner says of the parameter under the new scene COMP (nothing: it was not asked)
    let checked = false, why = '';
    const there = inspects.get(dest);
    if (there) {
      checked = true;
      const p = findPar(there, b.par);
      if (!p) why = `${dest} has no parameter ${b.par}`;
      else if (!p.drivable || !p.kind) why = `${dest} › ${p.name} cannot be driven`;
      else if (row.from === 'saved' && p.kind !== b.kind) why = `${dest} › ${p.name} is another kind of parameter`;
    } else if (missing.has(dest)) { checked = true; why = `TouchDesigner has no operator ${dest}`; }
    // a lane bound by its name: what it binds to now is known for sure only from a listed operator
    const known = row.from === 'saved' || (!!inspects.get(path) && !row.problem);
    const { id: _id, ...kept } = b;
    if (why) {
      const left: TdRepointPlan['left'][number] = { laneId: row.lane.id, label: row.label, op: path, par: b.par, reason: why };
      // bound by its name: it stays where it was — stored, or (not known for sure) named by its full path
      if (row.from === 'name') {
        if (known) left.bind = { ...kept, op: path };
        else { const n = `${path} › ${tdLaneParWord(row.lane.name)}${rangeSuffix(row.lane.name) ? ` ${rangeSuffix(row.lane.name).trim()}` : ''}`; if (n !== row.lane.name) left.rename = n; }
      }
      out.left.push(left);
      continue;
    }
    const rename = tdRepointName(row.lane.name, out.from, out.to, path, dest) ?? undefined;
    const move: TdRepointPlan['moves'][number] = { laneId: row.lane.id, label: row.label, from: path, to: dest, par: b.par, checked, ...(rename ? { rename } : {}) };
    if (row.from === 'saved') move.bind = { ...kept, op: dest };
    else if (!rename) {
      // bound by a name that does not say the scene COMP (an operator name under the TARGET): stored, when known
      // (the short form under a scene COMP of the same name follows it by itself)
      const first = splitTdLaneName(row.lane.name).parts[0] ?? '';
      const followsComp = !first.startsWith('/') && first === opName(out.to) && first === opName(out.from);
      // a name under a TARGET that moves along follows it
      const followsTarget = targetMoves && !first.startsWith('/') && !followsComp;
      if (!followsComp && !followsTarget) {
        if (!known) { out.left.push({ laneId: row.lane.id, label: row.label, op: path, par: b.par, reason: `it is bound by its name under the TARGET and ${path} was not read from TouchDesigner — LINK it under the new scene COMP` }); continue; }
        move.bind = { ...kept, op: dest };
      }
    }
    out.moves.push(move);
  }
  return out;
}

// ---------- the scene's state ----------

export type TdSceneState = 'BAKED' | 'STALE' | 'INCOMPLETE' | 'NOT BAKED' | 'NO LANES' | 'NOT IN SET LIST';

/** a held scene's length against the set list's (seconds; the set list's null: no end known, nothing to compare) */
const lengthDiffers = (held: number | null, want: number | null | undefined) => want != null && !(held !== null && Math.abs(held - want) <= 1e-6);

/**
 * What the song's scene is, in this order: NOT IN SET LIST (no song); NO LANES (nothing to bake: the caller passes
 * `currentVersion` null when the song has no binding and no lane binds by name — a scene of no lanes, baked, only
 * switches its COMP on); NOT BAKED (TouchDesigner does not hold it); STALE — what TouchDesigner holds is another bake
 * than the lanes make now, or no bake StruKture stamped, its Start TC is not the song's, its length is not the one the
 * set list gives the song (`setListLength`, when known: tdSceneLengths), or it was baked at another rate than
 * TouchDesigner runs at (`tdRate`, when known); INCOMPLETE — the bake TouchDesigner holds left bound lanes out (the
 * stamp names them); STALE — its read-back did not verify; else BAKED.
 */
export function tdSceneState(song: Song | null, record: TdSongRecord | undefined, held: TdSceneSummary | undefined, currentVersion: string | null, tdRate?: number, setListLength?: number | null): TdSceneState {
  if (!song) return 'NOT IN SET LIST';
  if (currentVersion === null) return 'NO LANES';
  if (!held) return 'NOT BAKED';
  const stamp = record?.bake && record.bake.version === held.bakeVersion ? record.bake : undefined;
  if (held.bakeVersion !== currentVersion || !stamp || held.startTc !== song.tcOffset) return 'STALE';
  if (lengthDiffers(held.length, setListLength)) return 'STALE';
  if (tdRate !== undefined && Number.isFinite(tdRate) && held.rate !== tdRate) return 'STALE';
  if (stamp.leftOut?.length) return 'INCOMPLETE';
  if (!stamp.verified) return 'STALE';
  return 'BAKED';
}

/**
 * The component's output resolution (status.output) as the panel shows it — `1920×1080 · 16:9` — and its shape (w / h)
 * for the thumbnail boxes. null when the component reports none, or a size that is not one.
 */
export function tdOutputOf(st: TdStatus | null | undefined): { w: number; h: number; ratio: number; label: string; fit: string } | null {
  const o = st?.output;
  if (!o || typeof o !== 'object') return null;
  const w = Math.round(Number(o.w)), h = Math.round(Number(o.h));
  if (!(w > 0 && h > 0 && w <= 65536 && h <= 65536)) return null;
  const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
  const g = gcd(w, h);
  const aspect = typeof o.aspect === 'string' && o.aspect.trim() ? o.aspect.trim()
    : w / g <= 64 && h / g <= 64 ? `${w / g}:${h / g}` : `${(Math.round((w / h) * 100) / 100).toFixed(2)}:1`;
  return { w, h, ratio: w / h, label: `${w}×${h} · ${aspect}`, fit: typeof o.fit === 'string' ? o.fit : '' };
}

/**
 * Scene COMPs inside another song's scene COMP: for each song whose scene COMP holds others (an ancestor of theirs),
 * those songs. The component switches a scene COMP off (cooking) while its song does not play, so a COMP holding the
 * live scene's COMP can black that scene out. Songs that share one COMP are not an overlap (one rig for several songs).
 */
export function tdSceneOverlaps(songs: readonly { id: string; sceneComp?: string | null }[]): { outer: string; inner: string[] }[] {
  const norm = (p: string) => p.trim().replace(/\/+$/, '');
  const withComp = songs.filter((s) => typeof s.sceneComp === 'string' && s.sceneComp.trim().startsWith('/')).map((s) => ({ id: s.id, path: norm(s.sceneComp as string) }));
  const out: { outer: string; inner: string[] }[] = [];
  for (const a of withComp) {
    const inner = withComp.filter((b) => b.id !== a.id && b.path !== a.path && b.path.startsWith(`${a.path}/`)).map((b) => b.id);
    if (inner.length) out.push({ outer: a.id, inner });
  }
  return out;
}

/**
 * The scene COMP overlaps TouchDesigner reports (status.sceneOverlaps: a song's COMP containing other songs'), as
 * tdSceneOverlaps gives them, merged with `own` — each outer song once, its inner songs once each. Only songs in `songIds`
 * count (the set list's); an older component reports none, and a malformed entry is passed over.
 */
export function tdMergeSceneOverlaps(own: readonly { outer: string; inner: string[] }[], st: TdStatus | null | undefined, songIds: ReadonlySet<string>): { outer: string; inner: string[] }[] {
  const out = new Map<string, Set<string>>();
  const add = (outer: string, inner: readonly string[]) => {
    const keep = inner.filter((id) => id !== outer && songIds.has(id));
    if (!songIds.has(outer) || !keep.length) return;
    const set = out.get(outer) ?? new Set<string>();
    for (const id of keep) set.add(id);
    out.set(outer, set);
  };
  for (const o of own) add(o.outer, o.inner);
  const theirs = Array.isArray(st?.sceneOverlaps) ? st!.sceneOverlaps : [];
  for (const o of theirs) {
    if (!o || typeof o.song !== 'string' || !Array.isArray(o.contains)) continue;
    add(o.song, o.contains.filter((x): x is string => typeof x === 'string'));
  }
  return [...out].map(([outer, inner]) => ({ outer, inner: [...inner] }));
}

/** where the GPU readout turns hot, and SHOW CHECK's td-gpu-hot warns: load, VRAM used (% of the card's), temperature */
export const TD_GPU_HOT = { loadPct: 90, vramPct: 90, tempC: 85 } as const;

const finite = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The graphics card as the title bar shows it — `GPU 52% · 6.2/23.9 GB · 62°C` — and whether it runs hot (TD_GPU_HOT),
 * with why. null when the component reports no card (an older component, or no figures).
 */
export function tdGpuOf(st: TdStatus | null | undefined): { label: string; hot: boolean; why: string[]; name: string; source: string; loadPct: number | null; vramUsedGb: number | null; vramTotalGb: number | null; tempC: number | null; powerW: number | null } | null {
  const c = st?.gpu?.card;
  if (!c || typeof c !== 'object') return null;
  const loadPct = finite(c.loadPct), vramUsedGb = finite(c.vramUsedGb), vramTotalGb = finite(c.vramTotalGb), tempC = finite(c.tempC), powerW = finite(c.powerW);
  const parts = [`GPU${loadPct !== null ? ` ${Math.round(loadPct)}%` : ''}`];
  if (vramUsedGb !== null && vramTotalGb) parts.push(`${vramUsedGb.toFixed(1)}/${vramTotalGb.toFixed(1)} GB`);
  if (tempC !== null) parts.push(`${Math.round(tempC)}°C`);
  const why: string[] = [];
  if (loadPct !== null && loadPct >= TD_GPU_HOT.loadPct) why.push(`load ${Math.round(loadPct)} %`);
  if (vramUsedGb !== null && vramTotalGb && (vramUsedGb / vramTotalGb) * 100 >= TD_GPU_HOT.vramPct) why.push(`VRAM ${vramUsedGb.toFixed(1)} of ${vramTotalGb.toFixed(1)} GB`);
  if (tempC !== null && tempC >= TD_GPU_HOT.tempC) why.push(`${Math.round(tempC)} °C`);
  return {
    label: parts.join(' · '), hot: why.length > 0, why, name: typeof c.name === 'string' ? c.name : '', source: typeof c.source === 'string' ? c.source : '',
    loadPct, vramUsedGb, vramTotalGb, tempC, powerW,
  };
}

const GPU_STATE: Record<TdGpuSceneState, string> = { live: 'LIVE', preroll: 'PRE-ROLL', tail: 'TAIL', unloading: 'UNLOADING', unloaded: 'UNLOADED', loaded: 'LOADED' };

/** MB as the set list shows a scene's GPU memory */
const fmtMb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`);

/**
 * A scene COMP's state in TouchDesigner's GPU monitor (status.gpu.scenes, matched by path) as a set-list row shows it —
 * `LIVE 25 MB`, `UNLOADED` — with its memory (MB, null when not known). null when the component reports none for it.
 */
export function tdGpuSceneOf(st: TdStatus | null | undefined, comp: string | null | undefined): { state: TdGpuSceneState; mb: number | null; label: string } | null {
  const scenes = st?.gpu?.scenes;
  if (!comp || !Array.isArray(scenes)) return null;
  const norm = (p: string) => p.trim().replace(/\/+$/, '');
  const want = norm(comp);
  const hit = scenes.find((x) => x && typeof x.comp === 'string' && norm(x.comp) === want);
  if (!hit || !Object.prototype.hasOwnProperty.call(GPU_STATE, hit.state)) return null;
  const mb = finite(hit.mem_mb);
  const shown = mb !== null && mb > 0 && hit.state !== 'unloaded';
  return { state: hit.state, mb, label: `${GPU_STATE[hit.state]}${shown ? ` ${fmtMb(mb)}` : ''}` };
}

/**
 * Each set-list song's scene length as the set list plays it (tcRanges): from its Start TC to its end or the next song's
 * Start TC, whichever comes first — every song's start counts, with a scene in TouchDesigner or not — so TouchDesigner,
 * which ends a scene at its length or at the next scene IT holds, hands over where StruKture does. null: no end known (a
 * last song whose length is not known). `dur`: the song's length in seconds (null when not known).
 */
export function tdSceneLengths(songs: readonly { id: string; tcOffset: string; dur: number | null; missing?: boolean }[], fpsSel: string): Record<string, number | null> {
  const ranges = tcRanges(songs.map((s) => ({ tcOffset: s.tcOffset, dur: s.dur, missing: s.missing })), fpsSel);
  return Object.fromEntries(ranges.map((r) => [songs[r.i].id, Number.isFinite(r.end) ? r.end - r.start : null]));
}

// ---------- show timecode as TIMECODE OUT counts it ----------
//
// TIMECODE OUT (ltcGen.renderLtc, the native SmpteEngine / LtcRenderer, MTC and Art-Net) sends at show second τ the
// frame N = ⌊τ × R + 1e-6⌋, R the real frame rate (24000/1001 at 23.976, 30000/1001 at both 29.97s, else the rate),
// labelled at the nominal rate (24, 25 or 30 frames a label second) — drop-frame relabels: N + 18⌊N/17982⌋ +
// 2⌊(N mod 17982 − 2)/1798⌋. A song plays from τ = its TC offset (tcOffsetSec) + its position. The inverse below is
// what the Strukture Timeline reads a label as (tl_core.hmsf_to_seconds), so TouchDesigner's show time is exactly the
// one TIMECODE OUT meant, drop-frame included.

/** Real frames per second at the set list's rate: the rate TIMECODE OUT counts frames at. */
export function tdTcFrameRate(fpsSel: string): number { return ltcRate(tcFps(fpsSel).sel).fps; }

/**
 * A label's frame number as TIMECODE OUT counts it: ((h·60 + m)·60 + s)·nominal + f, less at 29.97 DF the two frames
 * dropped at every minute but each tenth, 2·(M − ⌊M/10⌋) with M = 60h + m. null when it is no label, or one that does
 * not exist at the rate (a frame past the nominal rate, ;00 or ;01 of a dropped minute).
 */
export function tdTcFrames(label: string | null | undefined, fpsSel: string): number | null {
  const m = /^(\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})[:;.](\d{1,2})$/.exec(String(label ?? '').trim());
  if (!m) return null;
  const { sel, df } = tcFps(fpsSel);
  const nom = ltcRate(sel).nom;
  const [h, mi, s, f] = m.slice(1).map(Number);
  if (h > 23 || mi > 59 || s > 59 || f >= nom || (df && f < 2 && s === 0 && mi % 10 !== 0)) return null;
  const minutes = 60 * h + mi;
  return (minutes * 60 + s) * nom + f - (df ? 2 * (minutes - Math.floor(minutes / 10)) : 0);
}

/** A label → the show second TIMECODE OUT starts sending it at: its frame number over the real rate. null: no label. */
export function tdTcSeconds(label: string | null | undefined, fpsSel: string): number | null {
  const n = tdTcFrames(label, fpsSel);
  return n === null ? null : n / tdTcFrameRate(fpsSel);
}

/**
 * A song's Start TC → the scene's `startSec`: the start of the frame TIMECODE OUT sends at the song's first sample,
 * ⌊tcOffsetSec × R + 1e-6⌋ / R. TouchDesigner's scene time for a label is then tdTcSeconds(label) − startSec: 0 on the
 * song's first frame, a whole number of frames on every later one. At every rate but 29.97 DF it is the Start TC
 * label's own seconds (tdTcSeconds). TIMECODE OUT places the offset as label seconds (tcOffsetSec), which drop-frame
 * labels drift from — up to two frames within each ten minutes, and a tenth of a frame an hour — so at 29.97 DF it can
 * start the song a frame or two either side of the Start TC's label; startSec follows what it sends.
 */
export function tdStartSec(tc: string | null | undefined, fpsSel: string): number {
  const r = tdTcFrameRate(fpsSel);
  return Math.floor(tcOffsetSec(tc, fpsSel) * r + 1e-6) / r;
}

// ---------- the clock as the panel shows it: its source, the Show Rate, the latency ----------

const SOURCE_LABEL: Record<string, string> = { timecode: 'LTC/MTC', artnet: 'ART-NET', internal: 'INTERNAL', project: 'PROJECT', chop: 'CHOP SECONDS' };

/** The component's clock source as the panel and the MCP name it: LTC/MTC, ART-NET, INTERNAL, PROJECT, CHOP SECONDS. */
export function tdSourceLabel(source: string | null | undefined): string {
  return source ? SOURCE_LABEL[source] ?? String(source).toUpperCase() : 'TC';
}

/** a rate as a person reads it: 60, 29.97, 23.976 */
const fpsText = (r: number) => String(Math.round(r * 1000) / 1000);

/**
 * TouchDesigner's Show Rate against the set list's timecode rate (23.976, 24, 25, 29.97 or 30, as the component counts
 * it): null when they agree or there is no status; else both. At another Show Rate the scenes are baked and played on
 * another frame grid than the timecode's — the component warns of it too.
 */
export function tdShowRateMismatch(status: TdStatus | null | undefined, fpsSel: string): { td: number; show: number } | null {
  if (!status || !(status.rate > 0)) return null;
  const show = tcFps(fpsSel).fps;
  return Math.abs(status.rate - show) < 1e-3 ? null : { td: status.rate, show };
}

/** What to do about a Show Rate that is not the show's. */
export function tdShowRateHint(m: { td: number; show: number }): string {
  return `TouchDesigner plays at ${fpsText(m.td)} fps, the show is ${fpsText(m.show)} — set SHOW RATE ${fpsText(m.show)} in TouchDesigner, press MATCH, then BAKE ALL`;
}

/**
 * One MEASURE LATENCY reading, ms: StruKture's heard song position at the status read's midpoint — heardSec plus the
 * time from its reading to the midpoint, × the playback rate — less TouchDesigner's (its show second less the song's
 * startSec). Positive: TouchDesigner trails the sound by that much more than its Latency makes up.
 */
export function tdLatencySampleMs(o: { heardSec: number; perfMs: number; rate: number; t0: number; t1: number; tdSeconds: number; startSec: number }): number {
  const mid = (o.t0 + o.t1) / 2;
  const heard = o.heardSec + ((mid - o.perfMs) / 1000) * o.rate;
  return (heard - (o.tdSeconds - o.startSec)) * 1000;
}

/** The readings' median, and their spread: the width of their middle 80 % (an odd reading or two does not count). */
export function tdLatencySummary(samples: readonly number[]): { medianMs: number; spreadMs: number } {
  const v = [...samples].sort((a, b) => a - b);
  if (!v.length) return { medianMs: NaN, spreadMs: NaN };
  const at = (q: number) => { const x = q * (v.length - 1); const i = Math.floor(x); return v[i] + (v[Math.min(v.length - 1, i + 1)] - v[i]) * (x - i); };
  return { medianMs: at(0.5), spreadMs: at(0.9) - at(0.1) };
}

/** The sources the component reads through its clock (hold, freewheel, glitch refusal): TouchDesigner's tl_core.EXTERNAL. */
const EXTERNAL_SOURCES = ['timecode', 'artnet', 'chop'];
/** Does the component read this source through its clock (hold, freewheel, glitch refusal, Latency)? */
export const tdReadsThroughClock = (source: string | null | undefined): boolean => EXTERNAL_SOURCES.includes(String(source));

/**
 * Does the component play the show now: show timecode (or Art-Net, CHOP seconds) LOCKED and moving — not an
 * established hold — or FREEWHEEL, or its internal show clock playing. tl_core.show_running's rule.
 */
export function tdShowRunning(status: TdStatus | null | undefined): boolean {
  if (!status) return false;
  const c = status.clock;
  const src = String(c.source);
  if (EXTERNAL_SOURCES.includes(src)) return c.state === 'FREEWHEEL' || (c.state === 'LOCKED' && !c.held);
  return src === 'internal' && c.playing === true;
}

/** The preview TouchDesigner plays, from its status (authoritative); null when none or not reported. */
export function tdPreviewOf(status: TdStatus | null | undefined): { id: string; time: number; playing: boolean } | null {
  const p = status?.preview;
  return p && typeof p.id === 'string' ? p : null;
}

/** JSON with every object's keys in order: the same input is the same text whichever order it was built in */
function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map((x) => (x === undefined ? 'null' : stableJson(x))).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/**
 * Everything a bake reads, fingerprinted (as disguiseBridge.bakeVersion): the lanes, groups, moods and timing of the
 * snapshot (not when it was captured), the bindings (not their ids), the set list's rate and the scene COMP. Not the
 * Start TC: SEND TIMES moves it in TouchDesigner without new keys, and tdSceneState already calls a scene whose Start
 * TC is not the song's STALE.
 */
export function tdBakeVersion(input: { snapshot: EvalSnapshot; bindings: readonly TdBinding[]; fps: string; sceneComp: string }): string {
  const { capturedAt: _capturedAt, ...snap } = input.snapshot;
  void _capturedAt;
  return fnv1a(stableJson([
    snap,
    input.bindings.map((b) => [b.laneId, b.op, b.par, b.kind, b.lo, b.hi, b.menu ?? null]),
    input.fps, input.sceneComp,
  ]));
}
