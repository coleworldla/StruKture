/**
 * A pretend disguise Designer for the DISGUISE BRIDGE tests: its HTTP API (status, transport, python/registermodule,
 * python/execute) and the `strukture_link` module's ops, kept in memory and played with Designer's own evaluator
 * (disguiseEval.ts — measured against r32.4.22). Install it with setDisguiseHttp(host.http).
 */
import type { HttpReq, HttpRes } from '@/engine/disguiseApi';
import { d3Eval, type D3Key } from '@/engine/disguiseEval';
import type { D3Range, D3ResourceOption } from '@/engine/disguiseBridge';

export interface FakeField {
  name: string; label?: string; kind: 'float' | 'enum' | 'resource';
  range?: D3Range | null; options?: string[] | D3ResourceOption[]; resourceType?: string;
  keys: D3Key[]; res: [number, string][]; expression: string;
}
export interface FakeLayer { name: string; module: string; tStart: number; tEnd: number; fields: FakeField[] }
export interface FakeTrack { path: string; name: string; uid: string; bpm: number; lengthBeats: number; layers: FakeLayer[] }

export interface FakeDisguise {
  http: (req: HttpReq) => Promise<HttpRes>;
  tracks: FakeTrack[];
  osc: { path: string; name: string; receivePort: number; active: boolean; started: boolean; receiving: boolean }[];
  /** trackUid: the track object the transport holds — like Designer's, it stays the old copy when a re-bake replaces it */
  transport: { trackPath: string; trackUid: string; beat: number; playing: boolean };
  registered: number;
  state: Record<string, unknown>;
  queue: Record<string, unknown>[];
  calls: string[];
  /** answer nothing (Designer closed) */
  down: boolean;
  /** seconds since the plugin last read Designer (null: never) */
  pluginAgo: number | null;
  /** fail this op on its nth call (1-based) — a bake that stops half way */
  failOp: { op: string; nth: number } | null;
  /** Designer's one-second limit: a bake call carrying more keys than this runs out of time and is rolled back (null: no limit) */
  limitKeys: number | null;
  /** …and a verify call reading more beats than this (its eval scans the keys) */
  limitBeats: number | null;
  /** plugins opened in Designer's own windows (their launcher dicts) */
  opened: Record<string, unknown>[];
}

const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const float = (name: string, value: number, range: D3Range | null = { min: 0, max: 1, default: 1, step: 0.001 }): FakeField => ({ name, kind: 'float', range, keys: [[0, Math.fround(value), 2]], res: [], expression: '' });

export function sampleTracks(): FakeTrack[] {
  return [
    {
      path: 'objects/track/fathom.apx', name: 'fathom', uid: '1001', bpm: 120, lengthBeats: 400,
      layers: [
        { name: 'Screen', module: 'VideoModule', tStart: 0, tEnd: 400, fields: [
          float('brightness', 1),
          float('speed', 1, { min: -4, max: 4, default: 1, step: 0.25 }),
          { name: 'blendMode', kind: 'enum', options: ['Over', 'Alpha', 'Add', 'Multiply'], range: { min: 0, max: 3, default: 1, step: 1 }, keys: [[0, 1, 2]], res: [], expression: '' },
          { name: 'mapping', kind: 'resource', resourceType: 'Projection', options: [{ path: 'objects/projection/a.apx', name: 'a' }, { path: 'objects/projection/b.apx', name: 'b' }], keys: [], res: [[0, 'objects/projection/a.apx']], expression: '' },
        ] },
        { name: 'Wash', module: 'ColourModule', tStart: 0, tEnd: 400, fields: [float('tint.r', 1), float('xCol', 0, null)] },
      ],
    },
    { path: 'objects/track/encore.apx', name: 'encore', uid: '1002', bpm: 90, lengthBeats: 200, layers: [] },
  ];
}

function ok(result: unknown): HttpRes { return { ok: true, status: 200, body: JSON.stringify({ status: { code: 0, message: '', details: [] }, result }) }; }
function pyOk(v: unknown): HttpRes { return { ok: true, status: 200, body: JSON.stringify({ status: { code: 0, message: '', details: [] }, d3Log: '', pythonLog: '', returnValue: JSON.stringify(v) }) }; }
function pyErr(msg: string): HttpRes {
  return { ok: false, status: 500, body: JSON.stringify({ status: { code: 5000, message: `Failed to run plugin: strukture_link\nError code: 0, Error message: class PythonException in 'x' (line 32):\n\t\nTraceback (most recent call last):\n\nValueError: ${msg}\n.\n`, details: [] } }) };
}

export function installDisguiseHost(tracks: FakeTrack[] = sampleTracks()): FakeDisguise {
  const h: FakeDisguise = {
    http: async () => ({ ok: false, status: 0, body: '' }), tracks: clone(tracks),
    osc: [{ path: 'objects/oscdevice/osc 1.apx', name: 'osc 1', receivePort: 7401, active: false, started: false, receiving: false }],
    transport: { trackPath: tracks[0]?.path ?? '', trackUid: tracks[0]?.uid ?? '', beat: 0, playing: false }, registered: 0, state: {}, queue: [], calls: [], down: false, pluginAgo: null, failOp: null,
    limitKeys: null, limitBeats: null, opened: [],
  };
  const track = (path: string) => { const t = h.tracks.find((x) => x.path === path); if (!t) throw new Error(`no Designer track at ${path}`); return t; };
  const layer = (t: FakeTrack, name: string) => { const l = t.layers.find((x) => x.name === name); if (!l) throw new Error(`no layer called ${name}`); return l; };
  const field = (l: FakeLayer, name: string) => { const f = l.fields.find((x) => x.name === name); if (!f) throw new Error(`no field ${name}`); return f; };
  const summary = (t: FakeTrack) => ({ path: t.path, name: t.name, uid: t.uid, bpm: t.bpm, steadyBpm: true, lengthBeats: t.lengthBeats, lengthSec: (t.lengthBeats * 60) / t.bpm, layers: t.layers.length });
  let copies = 0;
  const oscStatus = (port: number) => { const d = h.osc.find((x) => x.receivePort === port); return d ? { found: true, created: false, ...d, port } : { found: false, port }; };
  const ops: Record<string, (a: Record<string, unknown>) => unknown> = {
    hello: () => ({ version: h.registered, project: 'show', tracks: h.tracks.map(summary), osc: h.osc.map((d) => ({ ...d })) }),
    track: (a) => {
      const t = track(String(a.path));
      return { ...summary(t), layers: t.layers.map((l, i) => ({ name: l.name, uid: `${t.uid}-${i}`, module: l.module, tStart: l.tStart, tEnd: l.tEnd,
        fields: l.fields.map((f) => ({ name: f.name, label: f.label ?? f.name, type: f.kind === 'resource' ? `${f.resourceType}::RP` : 'float', kind: f.kind, keys: f.kind === 'resource' ? f.res.length : f.keys.length, expression: f.expression, range: f.range ?? null,
          ...(f.options ? { options: f.options } : {}), ...(f.resourceType ? { resourceType: f.resourceType } : {}), value: f.kind === 'resource' ? f.res[0]?.[1] ?? null : f.keys[0]?.[1] ?? null })) })) };
    },
    copy_track: (a) => {
      const src = track(String(a.path));
      const dst = src.path.replace(/\.apx$/, ' - StruKture.apx');
      h.tracks = h.tracks.filter((t) => t.path !== dst);
      const copy = clone(src);
      copy.path = dst; copy.name = `${src.name} - strukture`; copy.uid = `${src.uid}9${++copies}`;   // each copy is a new track object
      h.tracks.push(copy);
      return { path: dst, uid: copy.uid };
    },
    bake: (a) => {
      const f = field(layer(track(String(a.path)), String(a.layer)), String(a.field));
      const keys = a.keys as D3Key[];
      if (a.first) { if (a.clearExpression) f.expression = ''; f.keys = []; }
      for (const k of keys) {
        if (f.keys.length && k[0] <= f.keys[f.keys.length - 1][0]) throw new Error(`keys out of order at beat ${k[0]}`);
        f.keys.push([k[0], Math.fround(k[1]), k[2]]);
      }
      return { keys: f.keys.length };
    },
    bake_resource: (a) => {
      const f = field(layer(track(String(a.path)), String(a.layer)), String(a.field));
      if (a.clearExpression) f.expression = '';
      f.res = (a.switches as [number, string][]).map(([b, p]) => [b, p]);
      return { keys: f.res.length };
    },
    verify: (a) => {
      const f = field(layer(track(String(a.path)), String(a.layer)), String(a.field));
      const beats = a.beats as number[];
      if (f.kind === 'resource') return { values: beats.map((b) => [...f.res].reverse().find(([t]) => t <= b)?.[1] ?? f.res[0]?.[1] ?? null), keys: f.res.length };
      return { values: beats.map((b) => Math.fround(d3Eval(f.keys, b, f.range ? [f.range.min, f.range.max] : null))), keys: f.keys.length, expression: f.expression };
    },
    set_expr: (a) => {
      const prev: (string | null)[] = [];
      const missing: number[] = [];
      (a.items as { path: string; layer: string; field: string; expr: string }[]).forEach((it, i) => {
        const f = h.tracks.find((t) => t.path === it.path)?.layers.find((l) => l.name === it.layer)?.fields.find((x) => x.name === it.field);
        if (!f) { prev.push(null); missing.push(i); return; }
        prev.push(f.expression);
        f.expression = it.expr;
      });
      return { previous: prev, missing };
    },
    osc: (a) => {
      const port = Number(a.port);
      if (!a.create) return oscStatus(port);
      let d = h.osc.find((x) => x.receivePort === port);
      const created = !d;
      if (!d) { d = { path: 'objects/oscdevice/strukture.apx', name: 'strukture', receivePort: port, active: false, started: false, receiving: false }; h.osc.push(d); }
      d.active = true; d.started = true;
      return { ...oscStatus(port), created };
    },
    transport: () => {
      const t = h.tracks.find((x) => x.path === h.transport.trackPath);
      return { transport: 'default', beat: h.transport.beat, playing: h.transport.playing, ...(t ? { track: { path: t.path, uid: h.transport.trackUid, name: t.name, bpm: t.bpm } } : {}) };
    },
    poll: (a) => {
      if (a.standby) return { queue: [], transport: ops.transport({}), version: h.registered, pluginAgo: h.pluginAgo };
      h.state = (a.state as Record<string, unknown>) ?? {};
      const q = h.queue.splice(0);
      const out: Record<string, unknown> = { queue: q, transport: ops.transport({}), version: h.registered, pluginAgo: h.pluginAgo };
      if (a.oscPort) out.osc = oscStatus(Number(a.oscPort));
      return out;
    },
  };
  h.http = async (req: HttpReq): Promise<HttpRes> => {
    if (h.down) return { ok: false, status: 0, body: '', error: 'connection refused' };
    const path = new URL(req.url).pathname;
    const body = req.body ? JSON.parse(req.body) as Record<string, unknown> : {};
    h.calls.push(`${req.method} ${path}`);
    if (path === '/api/session/status/project') return ok({ projectPath: 'show\\show.d3', version: { major: 32, minor: 4, hotfix: 22, revision: 271500, releaseType: 'Pro' } });
    if (path === '/api/service/system/projects') return ok([{ projects: [{ path: 'C:\\Users\\me\\Documents\\d3 Projects\\show\\show.d3' }] }]);
    if (path === '/api/session/python/registermodule') { h.registered = Number(/^VERSION = (\d+)/m.exec(String(body.contents))?.[1] ?? 0); return ok(null); }
    if (path === '/api/session/python/execute') {
      const script = String(body.script ?? '');
      if (script.startsWith('return globals().get("VERSION"')) return pyOk(h.registered);
      const launch = /^from plugin import plugins_launcher as pl\npl\.openPlugin\((\{.*\})\)\nreturn 'opened'$/s.exec(script);
      if (launch) { h.opened.push(JSON.parse(launch[1]) as Record<string, unknown>); return pyOk('opened'); }
      const m = /^import d3\nreturn call\(d3, (".*")\)$/s.exec(script);
      if (!m) return pyErr(`the pretend Designer does not run: ${script.slice(0, 60)}`);
      if (!h.registered) return pyErr("global name 'call' is not defined");
      const req2 = JSON.parse(JSON.parse(m[1]) as string) as { op: string; args: Record<string, unknown> };
      h.calls.push(`op ${req2.op}`);
      const fn = ops[req2.op];
      if (!fn) return pyErr(`strukture_link has no op ${req2.op}`);
      if (h.failOp?.op === req2.op && --h.failOp.nth === 0) { h.failOp = null; return pyErr('TimeOutError'); }
      if (req2.op === 'bake' && h.limitKeys !== null && (req2.args.keys as unknown[]).length > h.limitKeys) { h.calls.push('limit bake'); return pyErr('TimeOutError'); }
      if (req2.op === 'verify' && h.limitBeats !== null && (req2.args.beats as unknown[]).length > h.limitBeats) { h.calls.push('limit verify'); return pyErr('TimeOutError'); }
      try { return pyOk(JSON.stringify(fn(req2.args ?? {}))); } catch (e) { return pyErr((e as Error).message); }
    }
    if (path === '/api/session/transport/gototrack') {
      const loc = ((body.transports as Record<string, unknown>[])[0].track ?? {}) as { uid?: string; name?: string };
      const t = h.tracks.find((x) => x.uid === loc.uid || x.name === loc.name);
      if (t) { h.transport.trackPath = t.path; h.transport.trackUid = t.uid; }
      h.transport.playing = (body.transports as Record<string, unknown>[])[0].playmode === 'Play';
      return ok(null);
    }
    if (path === '/api/session/transport/gototime') {
      const tr = (body.transports as Record<string, unknown>[])[0];
      const t = h.tracks.find((x) => x.path === h.transport.trackPath);
      h.transport.beat = (Number(tr.time) * (t?.bpm ?? 60)) / 60;
      h.transport.playing = tr.playmode === 'Play';
      return ok(null);
    }
    return { ok: false, status: 404, body: '<h1>404</h1>Route not found' };
  };
  return h;
}
