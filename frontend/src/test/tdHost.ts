/**
 * A pretend Strukture Timeline component for the TOUCHDESIGNER BRIDGE tests: every endpoint of protocol
 * strukture.timeline.1 (docs/TOUCHDESIGNER_BRIDGE_PROTOCOL.md) in memory — status, inspect, scene (whole or chunked,
 * validated like tl_core, swapped in only when whole), delete, verify (TouchDesigner's measured curves, tdEval.ts: the
 * float32 time index, and the frames spread over the range the component gives the scene, its last key or its length
 * plus 10 s — late through a scene whose range is not a whole number of frames, as TouchDesigner plays it), times,
 * scenecomp, thumb, preview, latency, setlist (`noSetlist`: an older component without it) — with the PIN and the
 * clock rules. installTdHost() puts it behind tdApi
 * (setTdHttp); uninstall() takes it away.
 */
import type { HttpReq, HttpRes, HttpFn } from '@/engine/bridgeHttp';
import { setTdHttp } from '@/engine/tdApi';
import { fromTuples, makeTdEvaluator, tdSceneEnd } from '@/engine/tdEval';
import {
  TD_PIN_HEADER, TD_PROTOCOL,
  type TdErrorCode, type TdInspect, type TdGpu, type TdOutput, type TdPar, type TdSceneOverlap, type TdScenePayload, type TdSceneSummary, type TdSetlistEntry, type TdSetlistSong, type TdStatus,
} from '@/engine/tdProtocol';

export type TdRoute = 'status' | 'inspect' | 'scene' | 'delete' | 'verify' | 'times' | 'scenecomp' | 'thumb_post' | 'thumb_get' | 'preview' | 'latency' | 'setlist';

export interface FakeTd {
  http: HttpFn;
  /** the scenes TouchDesigner holds, by id (what the last whole, valid upload of each said) */
  scenes: Map<string, TdScenePayload>;
  /** every request, in order */
  requests: HttpReq[];
  /** nothing answers (TouchDesigner closed) / answers again */
  down(): void;
  up(): void;
  /** the next request to `route` (after `skip` more of them) is refused with `code` */
  failNext(route: TdRoute, code: TdErrorCode, skip?: number, message?: string): void;
  /** runs before `route` is handled (a request held while a test changes something) */
  intercept(route: TdRoute, fn: ((req: HttpReq) => void | Promise<void>) | null): void;
  /** `playing`: the internal show clock plays (Clock Source internal) */
  clock: TdStatus['clock'];
  /** set: what `clock.seconds` reads at the moment each status is answered (a clock that runs); null: `clock.seconds` */
  secondsNow: (() => number | null) | null;
  /** the component's Show Rate (fps) */
  rate: number;
  /** the Show Rate setting and TouchDesigner's cook rate (undefined: a 1.0 component, which reports neither) */
  showRate?: string;
  cookRate?: number;
  /** set: All Adapters with a PIN — every client sends it */
  pin: string;
  /** operators `inspect` knows, by absolute path */
  ops: Map<string, TdInspect>;
  thumbs: Map<string, { at: number; data: string }>;
  /** how long a thumbnail grab takes (ms) */
  thumbDelayMs: number;
  preview: { id: string | null; at: number; play: boolean } | null;
  /** the status sentence */
  statusText: string;
  /** the set list the last POST setlist sent (null: none yet) */
  received: TdSetlistSong[] | null;
  /** what status reports as `setlist` (undefined: not reported); a test sets entries assigned in TouchDesigner */
  setlist?: TdSetlistEntry[];
  /** the component's own set-list merge (tl_core.merge_setlist) instead of `setlist`: what it keeps after each POST
   *  setlist — an assignment made in TouchDesigner stands while StruKture sends what it sent before, StruKture sending
   *  the same COMP takes it, another COMP wins — is what status reports */
  merge: boolean;
  /** (merge) someone gives a song a scene COMP in TouchDesigner: assignedBy td, assignedAt `at` (default now, on
   *  TouchDesigner's clock), what StruKture sent last kept */
  assignInTd(id: string, comp: string | null, at?: string): void;
  /** an older component: POST setlist is NOT_FOUND, as any path it does not know */
  noSetlist: boolean;
  /** what status reports as `output` (undefined: not reported, as an older component) */
  output?: TdOutput;
  /** what status reports as `gpu` and `sceneOverlaps` (undefined: not reported, as an older component) */
  gpu?: TdGpu;
  sceneOverlaps?: TdSceneOverlap[];
  /** `warnings` the scene and scenecomp replies carry (undefined: none, as an older component) */
  replyWarnings?: string[];
  /** scenecomp replies say the template they made the COMP from, as sent (an older component does not) */
  echoTemplate: boolean;
  uninstall(): void;
}

const P = TD_PROTOCOL;
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const str = (v: unknown): v is string => typeof v === 'string';

/** Why a body is not a valid TdScenePayload (tl_core.validate_scene's rules), or null. */
export function tdScenePayloadProblem(raw: unknown): string | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'the request must be an object';
  const p = raw as Record<string, unknown>;
  if (p.protocol !== P) return `protocol must be ${P}`;
  const s = p.scene as Record<string, unknown> | undefined;
  if (!s || typeof s !== 'object') return 'scene must be an object';
  for (const k of ['id', 'name', 'startTc', 'fps', 'sceneComp', 'bakeVersion', 'bakedAt', 'baker']) if (!str(s[k]) || (k === 'id' && !s[k])) return `scene.${k} must be a string`;
  for (const k of ['order', 'startSec', 'rate', 'worstError']) if (!fin(s[k])) return `scene.${k} must be a finite number`;
  if (!((s.rate as number) > 0)) return 'scene.rate must be greater than 0';
  if (s.length !== null && !fin(s.length)) return 'scene.length must be a finite number or null';
  if (s.target !== null && !str(s.target)) return 'scene.target must be a string or null';
  if (s.thumbAt !== null && !fin(s.thumbAt)) return 'scene.thumbAt must be a finite number or null';
  if (!Array.isArray(p.channels)) return 'channels must be a list';
  const ids = new Set<string>();
  for (const c0 of p.channels) {
    const c = c0 as Record<string, unknown>;
    if (!c || typeof c !== 'object' || !str(c.id) || !c.id) return 'channel.id must be a non-empty string';
    if (ids.has(c.id)) return `duplicate channel ids: ${c.id}`;
    ids.add(c.id);
    if (!['float', 'int', 'toggle', 'menu'].includes(c.kind as string)) return `${c.id}: unknown kind ${String(c.kind)}`;
    for (const k of ['op', 'par', 'lane']) if (!str(c[k])) return `${c.id} ${k} must be a string`;
    if (c.kind === 'menu' ? !(Array.isArray(c.menu) && c.menu.length && c.menu.every(str)) : c.menu !== undefined && c.menu !== null) return `${c.id}: menu`;
    if (!Array.isArray(c.keys) || !c.keys.length) return `${c.id}: keys must be a non-empty list`;
    let prev = -Infinity;
    for (const [i, k0] of (c.keys as unknown[]).entries()) {
      const k = k0 as unknown[];
      if (!Array.isArray(k) || k.length < 3 || k.length > 5 || !fin(k[0]) || !fin(k[1])) return `${c.id} key ${i} must be [t, v, fn, inSlope?, outSlope?]`;
      if (!['constant', 'linear', 'cubic'].includes(k[2] as string)) return `${c.id} key ${i}: unknown function ${String(k[2])}`;
      if (k[2] === 'cubic' ? !(k.length === 5 && fin(k[3]) && fin(k[4])) : k.length !== 3) return `${c.id} key ${i}: slopes belong on a cubic key, both of them`;
      if (!(k[0] > prev)) return `${c.id}: key times must strictly increase`;
      prev = k[0];
    }
  }
  return null;
}

const opName = (name: string) => { const s = name.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'scene'; return /^\d/.test(s) ? `n${s}` : s; };
const OP_PATH = /^\/(?:[A-Za-z0-9_]+(?:\/[A-Za-z0-9_]+)*)?$/;
const JPEG = 'Zm9vYmFy';

/** A COMP's inspect answer with these custom parameters. */
export function fakeComp(path: string, pars: TdPar[] = [], children: TdInspect['children'] = []): TdInspect {
  return { ok: true, path, name: path.split('/').pop() || '', type: 'baseCOMP', pars, children };
}
/** A drivable float parameter (normMin…normMax the slider, min…max the clamp when clampMin / clampMax). */
export function fakeFloat(name: string, o: Partial<TdPar> = {}): TdPar {
  return { name, label: name, style: 'Float', page: 'Custom', min: 0, max: 1, normMin: 0, normMax: 1, clampMin: false, clampMax: false, mode: 'constant', kind: 'float', drivable: true, ...o };
}

interface HeldEntry { id: string; name: string; order: number; startTc: string; sceneComp: string; sent?: string; assignedBy?: 'strukture' | 'td'; assignedAt?: string | null }

export function installTdHost(): FakeTd {
  let isDown = false;
  /** (merge) the set list the component keeps, by song id */
  const held = new Map<string, HeldEntry>();
  const heldList = (): TdSetlistEntry[] => [...held.values()].sort((a, b) => a.order - b.order)
    .map((e) => ({ id: e.id, name: e.name, order: e.order, startTc: e.startTc, sceneComp: e.sceneComp || null, assignedBy: e.assignedBy ?? 'strukture', assignedAt: e.assignedAt ?? null }));
  const fails: { route: TdRoute; code: TdErrorCode; skip: number; message?: string }[] = [];
  const intercepts = new Map<TdRoute, (req: HttpReq) => void | Promise<void>>();
  const uploads = new Map<string, { parts: number; texts: Map<number, string> }>();
  let grabbing: string | null = null;

  const fake: FakeTd = {
    http: async (req) => handle(req),
    scenes: new Map(), requests: [],
    down: () => { isDown = true; }, up: () => { isDown = false; },
    failNext: (route, code, skip = 0, message) => { fails.push({ route, code, skip, message }); },
    intercept: (route, fn) => { if (fn) intercepts.set(route, fn); else intercepts.delete(route); },
    // no timecode reaching it (a bench TouchDesigner): nothing plays the show, so bakes, grabs and previews go ahead
    clock: { source: 'timecode', state: 'LOST', held: false, tc: null, fps: '30', seconds: null, dropouts: 0 },
    secondsNow: null, rate: 60, pin: '', ops: new Map(), thumbs: new Map(), thumbDelayMs: 40, preview: null, statusText: '', received: null, noSetlist: false, echoTemplate: false, merge: false,
    assignInTd(id, comp, at) {
      const h = held.get(id) ?? { id, name: id, order: held.size, startTc: '', sceneComp: '' };
      held.set(id, { ...h, sceneComp: comp ?? '', assignedBy: 'td', assignedAt: at ?? new Date().toISOString() });
    },
    uninstall: () => setTdHttp(null),
  };

  const reply = (status: number, body: unknown): HttpRes => ({ ok: status >= 200 && status < 300, status, body: JSON.stringify(body) });
  class Refusal { constructor(public code: TdErrorCode, public message: string) {} }
  const STATUS: Record<TdErrorCode, number> = { BAD_REQUEST: 400, PROTOCOL: 400, NOT_FOUND: 404, PIN: 403, FORBIDDEN: 403, REFUSED: 409, BUSY: 409, INTERNAL: 500 };
  const refuse = (code: TdErrorCode, message: string): never => { throw new Refusal(code, message); };
  /** show timecode runs (or the internal show clock plays): a grab or a preview would disturb the show */
  const showRuns = () => (['timecode', 'artnet', 'chop'].includes(String(fake.clock.source)) && (fake.clock.state === 'FREEWHEEL' || (fake.clock.state === 'LOCKED' && !fake.clock.held)))
    || (String(fake.clock.source) === 'internal' && fake.clock.playing === true);

  function summary(p: TdScenePayload): TdSceneSummary {
    const s = p.scene;
    return {
      id: s.id, name: s.name, order: s.order, startTc: s.startTc, startSec: s.startSec, length: s.length, rate: s.rate, sceneComp: s.sceneComp, target: s.target,
      bakeVersion: s.bakeVersion, bakedAt: s.bakedAt, baker: s.baker, worstError: s.worstError, channels: p.channels.length,
      keys: p.channels.reduce((n, c) => n + c.keys.length, 0), thumb: fake.thumbs.has(s.id), thumbAt: fake.thumbs.get(s.id)?.at ?? s.thumbAt, editedInTd: false, missing: [],
    };
  }

  function status(): TdStatus {
    return {
      ok: true, protocol: P, component: 'Strukture Timeline 1.0', td: '2025.33230', project: 'night_signal_show.toe', projectSaved: true, name: 'strukture_timeline',
      rate: fake.rate, ...(fake.showRate !== undefined ? { showRate: fake.showRate } : {}), ...(fake.cookRate !== undefined ? { cookRate: fake.cookRate } : {}),
      clock: { ...fake.clock, ...(fake.secondsNow ? { seconds: fake.secondsNow() } : {}) }, active: null, next: null,
      preview: fake.preview && fake.preview.id ? { id: fake.preview.id, time: fake.preview.at, playing: fake.preview.play } : null,
      scenes: [...fake.scenes.values()].map(summary).sort((a, b) => a.order - b.order), overridden: [], status: fake.statusText,
      ...(fake.merge ? { setlist: heldList() } : fake.setlist ? { setlist: fake.setlist.map((x) => ({ ...x })) } : {}),
      ...(fake.output ? { output: { ...fake.output } } : {}),
      ...(fake.gpu ? { gpu: structuredClone(fake.gpu) } : {}),
      ...(fake.sceneOverlaps ? { sceneOverlaps: structuredClone(fake.sceneOverlaps) } : {}),
    };
  }

  function applyScene(body: unknown): unknown {
    const bad = tdScenePayloadProblem(body);
    if (bad) refuse(/^protocol/.test(bad) ? 'PROTOCOL' : 'BAD_REQUEST', bad);
    const p = body as TdScenePayload;
    if (Math.abs(p.scene.rate - fake.rate) > 1e-9) refuse('REFUSED', `TouchDesigner runs at ${fake.rate} fps; bake again`);
    fake.scenes.set(p.scene.id, JSON.parse(JSON.stringify(p)) as TdScenePayload);
    return { ok: true, id: p.scene.id, channels: p.channels.length, keys: p.channels.reduce((n, c) => n + c.keys.length, 0), ...(fake.replyWarnings ? { warnings: [...fake.replyWarnings] } : {}) };
  }

  async function handle(req: HttpReq): Promise<HttpRes> {
    fake.requests.push(req);
    if (isDown) return { ok: false, status: 0, body: '', error: 'connection refused' };
    const url = new URL(req.url);
    const ep = url.pathname.replace(/^\/strukture\/v1\//, '');
    const route = (({ 'GET status': 'status', 'GET inspect': 'inspect', 'POST scene': 'scene', 'DELETE scene': 'delete', 'POST verify': 'verify', 'POST times': 'times',
      'POST scenecomp': 'scenecomp', 'POST thumb': 'thumb_post', 'GET thumb': 'thumb_get', 'POST preview': 'preview', 'POST latency': 'latency', 'POST setlist': 'setlist' }) as Record<string, TdRoute>)[`${req.method} ${ep}`];
    try {
      if (!route || !url.pathname.startsWith('/strukture/v1/') || (route === 'setlist' && fake.noSetlist)) refuse('NOT_FOUND', `no ${req.method} ${url.pathname} here`);
      if (fake.pin) {
        const given = Object.entries(req.headers ?? {}).find(([k]) => k.toLowerCase() === TD_PIN_HEADER.toLowerCase())?.[1];
        if (!given) refuse('PIN', 'PIN needed');
        if (given !== fake.pin) refuse('PIN', 'wrong PIN');
      }
      const hook = intercepts.get(route);
      if (hook) await hook(req);
      const f = fails.findIndex((x) => x.route === route);
      if (f >= 0) {
        if (fails[f].skip > 0) fails[f].skip--;
        else { const x = fails.splice(f, 1)[0]; refuse(x.code, x.message ?? `a ${x.code} the test asked for`); }
      }
      const q = url.searchParams;
      const body = req.body ? JSON.parse(req.body) as Record<string, unknown> : {};
      if (req.method === 'POST' && body.protocol !== P) refuse('PROTOCOL', `protocol must be ${P}`);
      switch (route) {
        case 'status': return reply(200, status());
        case 'inspect': {
          const op = q.get('op') ?? '';
          if (!OP_PATH.test(op)) refuse('BAD_REQUEST', `op must be an absolute operator path such as /project1/scene, got '${op}'`);
          const hit = fake.ops.get(op);
          if (!hit) refuse('NOT_FOUND', `no operator at ${op}`);
          return reply(200, hit);
        }
        case 'scene': {
          if ('upload' in body) {
            const up = body.upload as { id: string; part: number; parts: number };
            if (!str(body.text) || !str(up?.id) || !Number.isInteger(up.part) || !Number.isInteger(up.parts) || up.part < 0 || up.part >= up.parts) refuse('BAD_REQUEST', 'a bad chunk envelope');
            const held = uploads.get(up.id) ?? { parts: up.parts, texts: new Map<number, string>() };
            if (held.parts !== up.parts) refuse('BAD_REQUEST', `upload ${up.id} changed its part count`);
            held.texts.set(up.part, body.text as string);
            uploads.set(up.id, held);
            if (held.texts.size < held.parts) return reply(200, { ok: true, pending: true, received: held.texts.size, parts: held.parts });
            uploads.delete(up.id);
            let joined: unknown;
            try { joined = JSON.parse([...Array(held.parts).keys()].map((i) => held.texts.get(i)).join('')); } catch { refuse('BAD_REQUEST', 'the joined upload is not JSON'); }
            return reply(200, applyScene(joined));
          }
          return reply(200, applyScene(body));
        }
        case 'delete': {
          const id = q.get('id') ?? '';
          if (!fake.scenes.has(id)) refuse('NOT_FOUND', `TouchDesigner holds no scene ${id}`);
          fake.scenes.delete(id);
          fake.thumbs.delete(id);
          return reply(200, { ok: true, id });
        }
        case 'verify': {
          const p = fake.scenes.get(String(body.id));
          if (!p) refuse('NOT_FOUND', `TouchDesigner holds no scene ${String(body.id)}`);
          const times = (body.times as number[]) ?? [];
          if (times.length > 20000) refuse('BAD_REQUEST', `at most 20000 times per verify, got ${times.length}`);
          const values: Record<string, number[]> = {};
          // as TouchDesigner plays them: its measured curves at the scene's rate over the scene's range, float32 out
          const end = tdSceneEnd(p!.channels.map((c) => c.keys[c.keys.length - 1][0]), p!.scene.length);
          for (const c of p!.channels) { const ev = makeTdEvaluator(fromTuples(c.keys), p!.scene.rate, end); values[c.id] = times.map((t) => Math.fround(ev.at(t))); }
          return reply(200, { ok: true, id: p!.scene.id, values });
        }
        case 'times': {
          const updated: string[] = [], unknown: string[] = [];
          for (const r of (body.scenes as { id: string; order: number; startTc: string; startSec: number; fps: string; length: number | null }[]) ?? []) {
            const p = fake.scenes.get(r.id);
            if (!p) { unknown.push(r.id); continue; }
            Object.assign(p.scene, { order: r.order, startTc: r.startTc, startSec: r.startSec, fps: r.fps, length: r.length });
            updated.push(r.id);
          }
          return reply(200, { ok: true, updated, unknown });
        }
        case 'scenecomp': {
          const base = `/project1/scenes/${opName(String(body.name ?? ''))}`;
          let path = base;
          for (let n = 2; fake.ops.has(path); n++) path = `${base}_${n}`;
          fake.ops.set(path, fakeComp(path));
          return reply(200, { ok: true, path, ...(fake.echoTemplate ? { template: body.template ?? true } : {}), ...(fake.replyWarnings ? { warnings: [...fake.replyWarnings] } : {}) });
        }
        case 'thumb_post': {
          const id = String(body.id), at = Number(body.at);
          if (showRuns()) refuse('REFUSED', 'show timecode is running: a thumbnail waits until StruKture stops');
          if (grabbing) refuse('BUSY', 'a thumbnail is being made; try again');
          if (!fake.scenes.has(id)) refuse('NOT_FOUND', `TouchDesigner holds no scene ${id}`);
          grabbing = id;
          setTimeout(() => {
            fake.thumbs.set(id, { at, data: JPEG });
            const p = fake.scenes.get(id);
            if (p) p.scene.thumbAt = at;
            grabbing = null;
          }, fake.thumbDelayMs);
          return reply(200, { ok: true, pending: true });
        }
        case 'thumb_get': {
          const id = q.get('id') ?? '';
          if (grabbing === id) refuse('NOT_FOUND', 'the thumbnail is still being made');
          const t = fake.thumbs.get(id);
          if (!t) refuse('NOT_FOUND', `no thumbnail for ${id}`);
          return reply(200, { ok: true, id, at: t!.at, mime: 'image/jpeg', data: t!.data });
        }
        case 'preview': {
          const id = body.id === null ? null : String(body.id);
          if (grabbing) refuse('BUSY', 'a thumbnail is being made; try again');
          if (id !== null && showRuns()) refuse('REFUSED', 'show timecode is running: a preview waits until StruKture stops');
          if (id !== null && !fake.scenes.has(id)) refuse('NOT_FOUND', `TouchDesigner holds no scene ${id}`);
          fake.preview = id === null ? null : { id, at: Number(body.at ?? 0), play: body.play === true };
          return reply(200, { ok: true });
        }
        case 'latency': {
          const ms = body.latencyMs;
          if (!fin(ms)) refuse('BAD_REQUEST', 'latencyMs must be a number');
          if (!((ms as number) >= 0 && (ms as number) <= 500)) refuse('BAD_REQUEST', `latencyMs must be from 0 to 500, got ${String(ms)}`);
          fake.clock.latencyMs = ms as number;
          return reply(200, status());
        }
        case 'setlist': {
          const songs = body.songs;
          if (!Array.isArray(songs)) refuse('BAD_REQUEST', 'songs must be a list');
          for (const s0 of songs as unknown[]) {
            const s = s0 as Record<string, unknown>;
            if (!s || typeof s !== 'object' || !str(s.id) || !s.id || !str(s.name) || !fin(s.order) || !str(s.startTc) || !fin(s.startSec)) refuse('BAD_REQUEST', 'a song needs id, name, order, startTc and startSec');
            if (s.length !== null && !fin(s.length)) refuse('BAD_REQUEST', `${String(s.id)}: length must be a finite number or null`);
            if (s.sceneComp !== null && !str(s.sceneComp)) refuse('BAD_REQUEST', `${String(s.id)}: sceneComp must be a string or null`);
          }
          fake.received = JSON.parse(JSON.stringify(songs)) as TdSetlistSong[];
          if (fake.merge) {
            // tl_core.merge_setlist
            const now = new Date().toISOString();
            const next = new Map<string, HeldEntry>();
            for (const s of fake.received) {
              const h = held.get(s.id);
              const sc = s.sceneComp ?? '';
              const e: HeldEntry = { id: s.id, name: s.name, order: s.order, startTc: s.startTc, sceneComp: sc, sent: sc, assignedBy: 'strukture', assignedAt: null };
              const same = !!h && (h.sceneComp ?? '') === sc;
              if (h?.assignedBy === 'td' && !same && sc === (h.sent ?? `${sc}\0`)) Object.assign(e, { sceneComp: h.sceneComp, assignedBy: 'td', assignedAt: h.assignedAt });
              else if (same) e.assignedAt = h!.assignedAt ?? null;
              else e.assignedAt = sc || h?.sceneComp ? now : null;
              next.set(s.id, e);
            }
            held.clear();
            for (const [k, v] of next) held.set(k, v);
          }
          return reply(200, { ok: true });
        }
      }
      return refuse('NOT_FOUND', 'unreachable');
    } catch (e) {
      if (e instanceof Refusal) return reply(STATUS[e.code], { ok: false, code: e.code, message: e.message });
      return reply(500, { ok: false, code: 'INTERNAL', message: `${(e as Error).name}: ${(e as Error).message}` });
    }
  }

  setTdHttp(fake.http);
  return fake;
}
