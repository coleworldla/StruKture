/** Strict, bounded codecs. A rejected import never partially replaces a library. */
import { REUSE_APPLICATION_BYTES, REUSE_APPLICATION_CAP, REUSE_ENTRY_KEY_CAP, REUSE_FILE_BYTES, REUSE_LIBRARY_KEY_CAP, REUSE_SNAPSHOT_CAP, type ProjectReuseLibrary, type ReuseApplication, type SongReuseData } from './reuseTypes';
import { validateRouteResponse } from './routeResponse';
import { validateRouteGate } from './routeGate';
import { validateRouteInts } from './routeInts';

type Obj = Record<string, unknown>;
type Result<T> = { ok: true; data: T } | { ok: false; error: string };
const fail = (message: string): never => { throw new Error(message); };
const obj = (x: unknown): Obj => x !== null && typeof x === 'object' && !Array.isArray(x) ? x as Obj : fail('Expected an object');
const arr = (x: unknown, max = 4096): unknown[] => Array.isArray(x) && x.length <= max ? x : fail(`Expected at most ${max} items`);
const str = (x: unknown, max = 1024): string => typeof x === 'string' && x.length <= max ? x : fail(`Expected text of at most ${max} characters`);
const id = (x: unknown): string => str(x, 160).trim() ? x as string : fail('An identity is empty');
const num = (x: unknown): number => typeof x === 'number' && Number.isFinite(x) ? x : fail('Expected a finite number');
const bool = (x: unknown): void => { if (typeof x !== 'boolean') fail('Expected a boolean'); };
const range = (x: unknown, lo: number, hi: number): number => { const n = num(x); return n >= lo && n <= hi ? n : fail('Number is outside its allowed range'); };
const kinds: Record<string, number> = { float: 1, vec2: 2, vec3: 3, vec4: 4, color: 4 };
const sourceKinds = new Set(['move', 'template', 'generator', 'snapshot']);
export const reuseCopy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
export function reuseBytes(value: unknown): number { return new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)).byteLength; }

/** Reject functions, cycles, nonfinite numbers, surprising prototypes and excessively deep payloads before cloning. */
function json(value: unknown, depth = 0, seen = new Set<object>()): void {
  if (depth > 40) fail('Reuse data is nested too deeply');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'number') { num(value); return; }
  if (typeof value === 'string') { str(value, 1_000_000); return; }
  if (typeof value !== 'object') fail('Reuse data must contain JSON values only');
  const o = value as object;
  if (seen.has(o)) fail('Reuse data is cyclic');
  seen.add(o);
  if (Array.isArray(value)) { if (value.length > REUSE_LIBRARY_KEY_CAP) fail('Reuse array is too large'); for (const v of value) json(v, depth + 1, seen); }
  else {
    if (Object.getPrototypeOf(o) !== Object.prototype && Object.getPrototypeOf(o) !== null) fail('Reuse data must contain plain objects');
    for (const [k, v] of Object.entries(o)) { str(k, 160); if (k === '__proto__' || k === 'constructor' || k === 'prototype') fail('Invalid object key'); if (v !== undefined) json(v, depth + 1, seen); }
  }
  seen.delete(o);
}
function unique(items: unknown[], field = 'id'): Set<string> {
  const ids = new Set<string>();
  for (const x of items) { const key = id(obj(x)[field]); if (ids.has(key)) fail(`Duplicate identity: ${key}`); ids.add(key); }
  return ids;
}
function points(value: unknown, negative = false): number {
  const ks = arr(value, REUSE_ENTRY_KEY_CAP);
  let last = -Infinity, stacked = 0;
  for (const x of ks) {
    const k = arr(x, 3); if (k.length < 2) fail('A key needs beat and value');
    const beat = num(k[0]); if ((!negative && beat < 0) || beat < last) fail('Key beats must be ordered');
    stacked = beat === last ? stacked + 1 : 1; if (stacked > 2) fail('At most two keys may share a beat');
    last = beat; range(k[1], 0, 1); if (k.length > 2) str(k[2], 256);
  }
  return ks.length;
}
function tracks(value: unknown): { ids: Set<string>; keys: number } {
  const list = arr(value); const ids = unique(list); let keys = 0;
  for (const x of list) { const t = obj(x); str(t.name); str(t.addr); str(t.color, 128); bool(t.smooth); keys += points(t.keys); if (keys > REUSE_ENTRY_KEY_CAP) fail('Entry exceeds 200,000 keys'); }
  return { ids, keys };
}
function groups(value: unknown, trackIds: Set<string>, move = false): void {
  const list = arr(value); unique(list); const used = new Set<string>(); const componentIds = new Set<string>();
  for (const x of list) {
    const g = obj(x); str(g.label); bool(g.linkKeyEdits); const n = kinds[str(g.kind, 16)];
    if (!n) fail('Unknown parameter kind');
    const cs = arr(g.components, 4); if (!cs.length || cs.length > n || ((!move || g.linkKeyEdits) && cs.length !== n)) fail('Parameter component count does not match its kind');
    const indices = new Set<number>();
    for (const c0 of cs) {
      const c = obj(c0); const lane = id(c[move ? 'laneId' : 'scalarTrackId']);
      if (!trackIds.has(lane) || used.has(lane)) fail('A component must own one existing lane'); used.add(lane); str(c.label);
      if (move) { const i = range(c.index, 0, n - 1); if (!Number.isInteger(i) || indices.has(i)) fail('Component order is invalid'); indices.add(i); }
      else { const cid = id(c.id); if (componentIds.has(cid)) fail('Duplicate component identity'); componentIds.add(cid); str(c.units); range(c.constantValue, 0, 1); const r = arr(c.authoredRange, 2); if (r.length !== 2) fail('A component range needs two values'); r.forEach(num); }
    }
  }
}
function metadata(x: Obj, version = true): void { id(x.id); str(x.name); num(x.createdAt); if (version) { if (x.version !== 1) fail('Unsupported reuse entry version'); num(x.updatedAt); } }
function notch(value: unknown): void {
  const n = obj(value); id(n.blockSha256); id(n.compositionGuid); id(n.propertyUniqueId);
  if (n.componentIndex !== undefined && !Number.isInteger(range(n.componentIndex, 0, 3))) fail('Invalid Notch component index');
}
function move(value: unknown): number {
  const m = obj(value); metadata(m); const c = obj(m.clip); if (c.v !== 1 || !['range', 'selection', 'parameter'].includes(str(c.source))) fail('Invalid move clip');
  const f = obj(c.frame); if (f.from !== 0 || num(f.to) < 0) fail('Invalid musical frame'); num(f.sectionOffset);
  const ls = arr(c.lanes); const ids = unique(ls); let total = 0;
  for (const x of ls) {
    const l = obj(x); str(l.name); str(l.unit, 160); const e = obj(l.extent); if (num(e.from) > num(e.to)) fail('Invalid lane extent');
    if (l.clip !== null) { const clip = obj(l.clip); if (num(clip.from) > num(clip.to)) fail('Invalid clip span'); range(clip.edgeError, 0, Infinity); total += points(clip.keys, true); }
    if (total > REUSE_ENTRY_KEY_CAP) fail('Move exceeds 200,000 keys');
  }
  groups(c.groups, ids, true); if (m.preview !== undefined) for (const v of arr(m.preview, 512)) range(v, 0, 1);
  return total;
}
function binding(value: unknown, ids?: Set<string>): void {
  const b = obj(value); id(b.id); const lane = id(b.sourceLaneId); if (ids && !ids.has(lane)) fail('Binding refers to a missing lane');
  str(b.controlName); if (b.controlGroup !== undefined) str(b.controlGroup); if (b.layerName !== undefined) str(b.layerName);
  if (b.notchBinding !== undefined) notch(b.notchBinding);
  if (b.choices !== undefined) for (const c of arr(b.choices)) { const v = obj(c); str(v.name); if (v.kind !== undefined) num(v.kind); }
  for (const k of ['variableId', 'curveId', 'layerId', 'destination']) if (k in b) fail('A semantic binding cannot carry native destination IDs');
}
function profile(value: unknown): void {
  const p = obj(value); if (p.schema !== 'strukture.notch-profile.v1') fail('Invalid Notch profile schema');
  const s = obj(p.source);
  for (const key of ['fileName', 'sha256', 'inspectionMethod', 'parserVersion', 'notchBuild', 'projectGuid', 'timeBase', 'xmlMember', 'xmlSha256']) str(s[key]);
  if (s.path !== undefined) str(s.path, 4096); range(s.byteSize, 0, Number.MAX_SAFE_INTEGER); str(p.inspectedAt); arr(p.warnings).forEach((x) => str(x));
  for (const c0 of arr(p.compositions)) {
    const c = obj(c0); str(c.guid, 160); str(c.name); range(c.xmlIndex, 0, Number.MAX_SAFE_INTEGER);
    for (const a0 of arr(c.authoredSegments)) { const a = obj(a0); if (a.start !== null) num(a.start); if (a.end !== null) num(a.end); obj(a.raw); }
    for (const n0 of arr(c.parameters)) {
      const n = obj(n0);
      for (const key of ['xmlUniqueId', 'name', 'group', 'sortKey', 'propertyName', 'propertyGroup', 'ownerGuid', 'ownerName', 'rawPropertyType', 'semanticType', 'provenance']) str(n[key]);
      bool(n.activeExport); const channels = range(n.channels, 0, 4096); if (!Number.isInteger(channels)) fail('Invalid Notch channel count');
      if (!['number', 'numbers', 'resource', 'text', 'unknown'].includes(str(n.valueKind))) fail('Invalid Notch value kind');
      for (const m0 of arr(n.componentMappings)) { const m = obj(m0); const index = range(m.index, 0, Math.max(0, channels - 1)); if (!Number.isInteger(index)) fail('Invalid component index'); str(m.label); }
      const r = obj(n.range); if (r.min !== null) num(r.min); if (r.max !== null) num(r.max); str(r.rawMin); str(r.rawMax);
      const stored = obj(n.storedValue); str(stored.raw, 65536); if (stored.parsed !== null) arr(stored.parsed).forEach(num);
      const raw = obj(n.raw); obj(raw.exposed); obj(raw.property); if (n.unsupportedReason !== null) str(n.unsupportedReason);
    }
  }
}
function template(value: unknown): number {
  const t = obj(value); metadata(t); const tr = tracks(t.tracks); groups(t.groups, tr.ids); bool(t.includesKeys); arr(t.profiles).forEach(profile);
  const rs = arr(t.routes); unique(rs);
  for (const x of rs) { const r = obj(x); str(r.sourceKey); str(r.sourceName); if (r.sourceLaneId !== undefined && !tr.ids.has(id(r.sourceLaneId))) fail('Route refers to a missing lane'); const m = obj(r.route); for (const k of ['src', 'color', 'target', 'addr']) str(m[k]); if (!['OSC', 'MIDI', 'DMX'].includes(str(m.kind))) fail('Unknown route kind'); bool(m.on); if ('songId' in m || 'id' in m || 'curve' in m) fail('Template routes use local source identities'); if (m.response !== undefined) { const response = validateRouteResponse(m.response); if (!response.ok) fail(`Invalid template response: ${response.error}`); } if (m.ints !== undefined && !validateRouteInts(m.ints)) fail('Invalid template whole numbers'); if (m.gate !== undefined) { const g = validateRouteGate(m.gate); if (!g.ok) fail(`Invalid template gate: ${g.error}`); } }
  const bs = arr(t.bindings); unique(bs); bs.forEach((b) => binding(b, tr.ids)); return tr.keys;
}
function snapshot(value: unknown): void {
  const s = obj(value); metadata(s, false); const tr = tracks(s.tracks); groups(s.groups, tr.ids);
  const scope = obj(s.scope); if (!['lane', 'parameter', 'song'].includes(str(scope.kind))) fail('Unknown snapshot scope');
  if (scope.kind === 'lane' && (!tr.ids.has(id(scope.trackId)) || tr.ids.size !== 1)) fail('Lane snapshot must contain its lane');
  if (scope.kind === 'parameter' && !arr(s.groups).some((g) => obj(g).id === id(scope.groupId))) fail('Parameter snapshot must contain its parameter');
  if (s.laneOwner !== undefined) { const own = obj(s.laneOwner); id(own.groupId); id(own.componentId); }
  if (s.constants !== undefined) for (const x of arr(s.constants)) { const c = obj(x); if (!tr.ids.has(id(c.trackId))) fail('Constant refers to a missing lane'); range(c.value, 0, 1); }
}
function application(value: unknown): void {
  const a = obj(value); id(a.id); num(a.createdAt); const s = obj(a.source); if (!sourceKinds.has(str(s.kind))) fail('Unknown recipe source'); str(s.name); range(s.version, 1, 1_000_000); if (s.id !== undefined) id(s.id);
  for (const [k, v] of Object.entries(obj(a.trackMap))) { id(k); id(v); }
  const r = obj(a.recipe); if (r.version !== 1 || r.kind !== s.kind) fail('Unknown or mismatched recipe version'); if (!('payload' in r) || !('options' in r)) fail('Recipe payload and options are required');
}
function checked<T>(value: unknown, check: () => void): Result<T> {
  try { json(value); check(); return { ok: true, data: reuseCopy(value) as T }; } catch (e) { return { ok: false, error: (e as Error).message }; }
}
export function validateReuseLibrary(value: unknown): Result<ProjectReuseLibrary> {
  return checked(value, () => {
    const o = obj(value); if (o.schema !== 1) fail('Unsupported reuse library schema');
    const ms = arr(o.moves, 2048), ts = arr(o.templates, 2048); unique(ms); unique(ts); let keys = 0;
    for (const m of ms) { keys += move(m); if (keys > REUSE_LIBRARY_KEY_CAP) fail('Library exceeds 1,000,000 keys'); }
    for (const t of ts) { keys += template(t); if (keys > REUSE_LIBRARY_KEY_CAP) fail('Library exceeds 1,000,000 keys'); }
    if (reuseBytes(value) > REUSE_FILE_BYTES) fail('Library exceeds 32 MiB');
  });
}
export function validateSongReuse(value: unknown): Result<SongReuseData> {
  return checked(value, () => {
    const o = obj(value); const ss = arr(o.snapshots, REUSE_SNAPSHOT_CAP); unique(ss); ss.forEach(snapshot);
    const as = arr(o.applications, REUSE_APPLICATION_CAP); unique(as); as.forEach(application);
    if (reuseBytes(as) > REUSE_APPLICATION_BYTES) fail('Saved recipes exceed 8 MiB');
    if (o.pendingBindings !== undefined) { const bs = arr(o.pendingBindings); unique(bs); for (const x of bs) { const b = obj(x); id(b.templateId); id(b.trackId); str(b.reason); binding(b.binding); } }
  });
}
export function retainApplications(apps: readonly ReuseApplication[]): { applications: ReuseApplication[]; dropped: string[] } {
  const sizes = apps.map((a) => { application(a); json(a); const size = reuseBytes(a); if (size + 2 > REUSE_APPLICATION_BYTES) fail(`Recipe is larger than 8 MiB: ${a.source.name}`); return size; });
  const order = apps.map((a, i) => ({ a, size: sizes[i] })).sort((a, b) => a.a.createdAt - b.a.createdAt);
  let bytes = 2 + sizes.reduce((a, b) => a + b, 0) + Math.max(0, sizes.length - 1); let first = 0;
  const dropped: string[] = [];
  while (order.length - first > REUSE_APPLICATION_CAP || bytes > REUSE_APPLICATION_BYTES) { const old = order[first++]; bytes -= old.size + (order.length - first ? 1 : 0); dropped.push(old.a.source.name); }
  return { applications: reuseCopy(order.slice(first).map((x) => x.a)), dropped };
}
