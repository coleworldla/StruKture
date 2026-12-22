/**
 * CURVE LAB over MCP [0.64.0]: what the operator drags out of CURVE LAB onto a KEYFRAMES lane, a model does by name —
 * get_curve_lab lists the behaviours, the source lanes as they are set, the easings, the shapes and the BLEND LAYER;
 * apply_curve bakes a behaviour, or stamps a shape, on lanes it names over a span it names, or shapes the segments that
 * start at given keys. The planner and the writer are the drop's own (curveDrop.ts, curveDropWrite.ts, generator.ts): the
 * same keys, ONE undo step, the same LOG line.
 *
 * A model's write is not the operator's: their lane, their selected keys and their range stay, and so does CURVE LAB — a
 * behaviour's options here shape this one bake, never the lane's own settings.
 */
import type { McpTool } from './mcp';
import type { CurvePayload } from './curveTypes';
import type { DropPlan } from './curveDrop';
import type { Blend } from './curves';
import type { BehaviorSpec } from './generator';
import { E, type KfPoint, type KfTrack, type LaneCfg } from './state';
import { bool, num, obj, only, str } from './mcpArgs';
import { findLane, namedParameter, namedSpan } from './mcpKfMoves';

const r3 = (x: number) => Math.round(x * 1000) / 1000;
/** a name as it is matched: letters and digits, whatever the case — a name with neither (★ 光) as it is written */
const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '') || s.trim().toLowerCase();
const POINTS_MAX = 512;

/** What each kind of shape does when it is stamped (curveDrop.ts, STAMP), and whether it can be laid between two keys. */
const DOES = {
  rise: 'a transition: from the lane\'s value there to the peak, and the lane carries on from it to its next key, or holds it after its last; also onto keys',
  fall: 'a transition, as a rise is: it ends on the peak you give, which may be lower than the lane; also onto keys',
  envelope: 'leaves the lane, reaches the peak and comes back: after it the lane is as it was; over a span only',
  shape: 'drawn between the lane\'s value and the peak, and after it the lane is as it was; over a span only',
} as const;

interface NamedShape { name: string; payload: CurvePayload; preset: boolean }

/** Every shape with a name: the easings, the recipes, the note shapes, then the ★ presets of this computer and the ☆ ones of the project. */
async function namedShapes(): Promise<NamedShape[]> {
  const { EASINGS, RECIPES, SN_CURVES, useCurvePresets } = await import('./curves');
  const recipe = (name: string): NamedShape => ({ name, payload: { kind: 'recipe', name }, preset: false });
  const { presets, fromProject } = useCurvePresets.getState();
  return [
    ...EASINGS.filter((e) => e.fn).map((e): NamedShape => ({ name: e.name, payload: { kind: 'easing', name: e.name }, preset: false })),
    ...RECIPES.map(recipe),
    ...SN_CURVES.slice(0, (SN_CURVES as readonly string[]).indexOf(RECIPES[0])).map(recipe),
    ...presets.map((p, i): NamedShape => ({ name: `${fromProject[i] ? '☆' : '★'} ${p.name}`, payload: { kind: 'preset', preset: structuredClone(p) }, preset: true })),
  ];
}

/** A shape by its name: exactly, then by letters and digits ('out cubic' = easeOutCubic); ★ or ☆ in front asks for a preset. */
async function shapeNamed(want: string): Promise<CurvePayload> {
  const all = await namedShapes();
  const star = /^\s*[★☆]/.test(want), k = key(want.replace(/^\s*[★☆]\s*/, ''));
  const of = (s: NamedShape) => (s.preset ? key(s.name.slice(1)) : key(s.name));
  const hit = all.find((s) => s.name === want.trim()) ?? all.find((s) => (star ? s.preset : true) && of(s) === k) ?? (star ? undefined : all.find((s) => s.payload.kind === 'easing' && of(s) === `ease${k}`));
  if (hit) return hit.payload;
  if (k === 'bezier') throw new Error('BEZIER takes its handles: bezier [x1, y1, x2, y2] instead of shape');
  if (k === 'custom') throw new Error('CUSTOM is a curve of your own: points [[x, y, mode], …] instead of shape');
  throw new Error(`no shape "${want}" — get_curve_lab lists the easings and shapes by name`);
}

// ---------- the arguments ----------

const unit = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;

function unitArg(v: unknown, name: string): number {
  if (!unit(v)) throw new Error(`${name} is a number from 0 to 1`);
  return v;
}
function bezierArg(v: unknown, name: string): [number, number, number, number] {
  if (!Array.isArray(v) || v.length !== 4 || !v.every(unit)) throw new Error(`${name} is four numbers from 0 to 1: [x1, y1, x2, y2]`);
  return [v[0], v[1], v[2], v[3]];
}
async function pointsArg(v: unknown, name: string): Promise<KfPoint[]> {
  const { modeKindOf } = await import('./parameterEvaluation');
  const bad = (why: string) => new Error(`${name}: ${why} — [[x, y, mode], …], x and y 0–1, x never going back, mode optional (linear, smooth, stepped, easein, easeout …)`);
  if (!Array.isArray(v) || v.length < 2 || v.length > POINTS_MAX) throw bad(`2 to ${POINTS_MAX} points`);
  return v.map((p: unknown, i): KfPoint => {
    if (!Array.isArray(p) || p.length < 2 || p.length > 3 || !unit(p[0]) || !unit(p[1])) throw bad(`point ${i + 1} is not one`);
    if (i && p[0] < (v[i - 1] as number[])[0]) throw bad(`point ${i + 1} goes back`);
    if (p[2] === undefined || p[2] === null) return [p[0], p[1]];
    if (typeof p[2] !== 'string' || !modeKindOf(p[2])) throw bad(`point ${i + 1} has no such mode`);
    return [p[0], p[1], p[2]];
  });
}

interface Bake { spec: BehaviorSpec; own: Partial<LaneCfg>; blend: Blend | null }

const BEHAVIOR_ARGS = ['lane', 'name', 'easing', 'bezier', 'ownPoints', 'eventShape', 'min', 'max', 'detail', 'blend'] as const;
/** the behaviours that play the EVENT SHAPE (curves.ts processed()): the pulses — and Envelope Follow on a lane of hits */
const playsShape = (behavior: string, events: boolean) => behavior === 'Beat Pulse' || behavior === 'Transient Pulse' || (behavior === 'Envelope Follow' && events);

/** The behaviour a model asks for: what it leaves out is as the lane is set in CURVE LAB, as a drop bakes it. */
async function behaviorArg(v: unknown): Promise<Bake> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('behavior is an object: { lane: "ENERGY", … }');
  const b = v as Record<string, unknown>;
  for (const k of Object.keys(b)) if (!(BEHAVIOR_ARGS as readonly string[]).includes(k)) throw new Error(`unknown argument: behavior.${k}`);
  const { BEHAVIORS, defaultCfg, EASINGS, isEventsLane, RECIPES } = await import('./curves');
  const { ANALYSIS_LANES, BEHAVIOR_LANES } = await import('./kfGen/audio');
  const { DROP_BEHAVIOR } = await import('./curveDropWrite');
  const { useApp } = await import('@/store/app');
  const lane = BEHAVIOR_LANES.find((l) => key(l) === key(String(b.lane ?? '')));
  if (!lane) throw new Error(`behavior.lane is the source lane: ${BEHAVIOR_LANES.join(', ')}`);
  const spec = DROP_BEHAVIOR(lane), own: Partial<LaneCfg> = {};
  if (b.name !== undefined) {
    const name = BEHAVIORS.find((x) => key(x) === key(String(b.name)));
    if (!name) throw new Error(`behavior.name is one of ${BEHAVIORS.join(', ')}`);
    spec.behavior = name;
  }
  if (b.easing !== undefined) {
    const names = [...EASINGS.map((e) => e.name), ...RECIPES], k = key(String(b.easing));
    const easing = names.find((x) => key(x) === k) ?? names.find((x) => key(x) === `ease${k}`);
    if (!easing) throw new Error(`behavior.easing "${String(b.easing)}" is no easing — get_curve_lab lists them`);
    spec.easing = easing;
  }
  if (b.bezier !== undefined) {
    if (b.easing !== undefined && spec.easing !== 'BEZIER') throw new Error('behavior.bezier is for the easing BEZIER');
    own.bez = bezierArg(b.bezier, 'behavior.bezier');
    spec.easing = 'BEZIER';
  }
  const now = E.laneCfg[lane] ?? defaultCfg(lane);
  const plays = spec.behavior === 'lane' ? now.behavior : spec.behavior;
  if (b.eventShape !== undefined) {
    if (!playsShape(plays, isEventsLane(lane))) throw new Error(`behavior.eventShape is played by Beat Pulse, Transient Pulse and, on KICK, SNARE and HAT, Envelope Follow — not by ${plays} on ${lane}`);
    own.shape = await pointsArg(b.eventShape, 'behavior.eventShape');
  }
  if (b.ownPoints !== undefined) {
    if (plays !== 'Manual Envelope' && (spec.easing === 'lane' ? now.easing : spec.easing) !== 'CUSTOM') throw new Error('behavior.ownPoints is for the behaviour Manual Envelope, or the easing CUSTOM');
    own.manual = await pointsArg(b.ownPoints, 'behavior.ownPoints');
  }
  if (b.min !== undefined) spec.min = unitArg(b.min, 'behavior.min');
  if (b.max !== undefined) spec.max = unitArg(b.max, 'behavior.max');
  if (b.detail !== undefined) {
    if (typeof b.detail !== 'number' || !(b.detail >= 0.002 && b.detail <= 0.08)) throw new Error('behavior.detail is a number from 0.002 (every wiggle, many keys) to 0.08 (the corners)');
    spec.detail = b.detail;
  }
  // the BLEND LAYER: left out, CURVE LAB's own — which it lays only on the lane selected there, as the drop does
  const app = useApp.getState();
  let blend: Blend | null = app.selLane === lane && app.blendLane !== 'none' ? { lane: app.blendLane, mode: app.blendMode, amt: app.blendAmt } : null;
  if (b.blend === null) blend = null;
  else if (b.blend !== undefined) {
    const l = b.blend as Record<string, unknown>;
    if (typeof l !== 'object' || Array.isArray(l)) throw new Error('behavior.blend is an object { lane, mode, amount }, or null for none');
    for (const k of Object.keys(l)) if (!['lane', 'mode', 'amount'].includes(k)) throw new Error(`unknown argument: behavior.blend.${k}`);
    const other = ANALYSIS_LANES.find((x) => key(x) === key(String(l.lane ?? '')));
    if (!other || other === lane) throw new Error(`behavior.blend.lane is another lane: ${ANALYSIS_LANES.filter((x) => x !== lane).join(', ')}`);
    const mode = l.mode === undefined ? 'ADD' : (['ADD', 'MULT', 'MAX'] as const).find((m) => m === String(l.mode).toUpperCase());
    if (!mode) throw new Error('behavior.blend.mode is ADD, MULT or MAX');
    blend = { lane: other, mode, amt: l.amount === undefined ? 0.5 : unitArg(l.amount, 'behavior.blend.amount') };
  }
  return { spec, own, blend };
}

/** The lanes named, or a parameter's components — each once. */
async function lanesArg(a: Record<string, unknown>): Promise<string[]> {
  if (a.lanes !== undefined && a.parameter !== undefined) throw new Error('name the lanes one way: lanes or parameter');
  if (a.parameter !== undefined) return (await namedParameter(String(a.parameter))).components.map((c) => c.scalarTrackId).filter((id) => E.kfTracks.some((t) => t.id === id));
  const names = Array.isArray(a.lanes) ? a.lanes.map(String) : [];
  if (!names.length) throw new Error('name the lanes: lanes [ids or names], or a parameter');
  return [...new Set(names.map((n) => findLane(n).id))];
}

/** The keys at these beats that start a segment — on a cut, the key that leaves. A beat with none is refused by name. */
function startsAt(tracks: readonly KfTrack[], beats: unknown): KfPoint[] {
  if (!Array.isArray(beats) || !beats.length || beats.length > 5000 || !beats.every((b) => typeof b === 'number' && Number.isFinite(b))) throw new Error('keys is a list of beats, each one a key of the lanes named');
  const names = tracks.map((t) => t.name.trim() || t.id).join(', ');
  const at = tracks.map((t) => new Map(t.keys.map((k, i) => [r3(k[0]), i])));
  const starts = new Set<KfPoint>(), none: number[] = [], last: number[] = [];
  for (const beat of beats as number[]) {
    let seen = false, begins = false;
    tracks.forEach((t, n) => {
      const i = at[n].get(r3(beat));
      if (i === undefined) return;
      seen = true;
      if (i + 1 < t.keys.length) { begins = true; starts.add(t.keys[i]); }
    });
    if (!seen) none.push(beat); else if (!begins) last.push(beat);
  }
  if (none.length) throw new Error(`no key at beat ${none.slice(0, 8).join(', ')} on ${names}`);
  if (last.length) throw new Error(`the key at beat ${last.join(', ')} is its lane's last: no segment starts there`);
  return [...starts];
}

/** Several lanes' plans as one: one undo step, one LOG line — said without what differs from lane to lane. */
function together(plans: DropPlan[], baked: boolean): DropPlan {
  if (plans.length === 1) return plans[0];
  const said = plans[0].label;
  const label = baked ? `${said.slice(0, said.lastIndexOf(' into '))} into ${plans.length} lanes`
    : plans.every((p) => p.label === said) ? said : said.replace(/ · (?:carries on to beat [\d.]+|holds from there)$/, '');
  return { ...plans[0], label, edits: plans.flatMap((p) => p.edits), stamped: plans.flatMap((p) => p.stamped) };
}

// ---------- the tools ----------

const POINTS = { type: 'array', items: { type: 'array' }, description: '[[x, y, mode], …]: x and y 0–1, mode optional (how it leaves the point: linear, smooth, stepped, easein, easeout …)' };
const BEZIER = { type: 'array', items: { type: 'number' }, minItems: 4, maxItems: 4, description: 'the two handles [x1, y1, x2, y2], 0–1' };

export const CURVE_LAB_TOOLS: McpTool[] = [
  {
    name: 'get_curve_lab',
    description: 'What CURVE LAB offers, for apply_curve: the behaviours and what each does; the source lanes, each as it is set in CURVE LAB (behaviour, easing, BEZIER handles, EVENT SHAPE, own points); the easings; the shapes — recipes, note shapes and the ★ (this computer\'s) and ☆ (the project\'s) presets — with what each does when stamped; the BLEND LAYER\'s lanes and modes, and the one on now. Reads only.',
    inputSchema: obj({}),
    run: async (a) => {
      only(a, []);
      const { BEHAVIORS, defaultCfg, EASINGS } = await import('./curves');
      const { ANALYSIS_LANES, BEHAVIOR_LANES } = await import('./kfGen/audio');
      const { curveClass } = await import('./curveTypes');
      const { BEH_HELP, MODE_HELP } = await import('./curveLabText');
      const { useApp } = await import('@/store/app');
      const app = useApp.getState();
      const shapes = (await namedShapes()).filter((s) => s.payload.kind !== 'easing').map((s) => ({ name: s.name, does: curveClass(s.payload) }));
      return {
        behaviors: BEHAVIORS.map((name) => ({ name, does: BEH_HELP[name] })),
        // read, never made: cfg() writes a lane's settings into the project the first time it is asked
        sources: BEHAVIOR_LANES.map((lane) => { const c = E.laneCfg[lane] ?? defaultCfg(lane); return { lane, behavior: c.behavior, easing: c.easing, ...(c.easing === 'BEZIER' ? { bezier: c.bez } : {}), eventShape: c.shape, ownPoints: c.manual }; }),
        easings: EASINGS.map((e) => e.name),
        shapes,
        does: DOES,
        blend: {
          lanes: ANALYSIS_LANES, modes: (['ADD', 'MULT', 'MAX'] as const).map((name) => ({ name, does: MODE_HELP[name] })), amount: '0–1',
          now: app.blendLane === 'none' ? null : { on: app.selLane, lane: app.blendLane, mode: app.blendMode, amount: app.blendAmt },
        },
      };
    },
  },
  {
    name: 'apply_curve',
    description: 'CURVE LAB onto KEYFRAMES lanes of the active song, as dragging it there does. WHAT, one of: behavior (an analysis lane\'s behaviour baked into keys: Envelope Follow, Beat Pulse, Transient Pulse, Section Ramp, Marker Ramp, Step Sequence, Manual Envelope — what you leave out is as that lane is set in CURVE LAB), shape (an easing, a recipe, a note shape or a ★ preset by name), bezier (handles) or points (a curve of your own). WHERE: lanes (ids or names) or parameter (all its components), over from / to beats, a section, span "loop" or "keyframes" — a shape is stamped once over the whole span, from the lane\'s own value to peak; keys (beats of keys) instead gives the segment each of them starts the shape between its own two values, for easings and ramps. The rest of each lane plays as before. ONE undo step for all the lanes, a LOG line, a LOCKed group refuses. The operator\'s selected lane, selected keys and range stay, and CURVE LAB\'s settings are not changed. preview: true says what it would write, and writes nothing. get_curve_lab lists the names.',
    inputSchema: obj({
      behavior: obj({
        lane: str('the source: ENERGY, VOCAL, LOW, BASS, MID, HIGH, BRIGHTNESS, DENSITY, KICK, SNARE or HAT'),
        name: str('the behaviour; left out, as the lane is set in CURVE LAB'),
        easing: str('an easing or recipe name, BEZIER or CUSTOM; left out, as set'),
        bezier: { ...BEZIER, description: `the easing BEZIER with these handles: ${BEZIER.description}` },
        ownPoints: { ...POINTS, description: `Manual Envelope's envelope, or the CUSTOM easing: ${POINTS.description}` },
        eventShape: { ...POINTS, description: `what each pulse plays: ${POINTS.description}` },
        min: num('0–1, default 0'), max: num('0–1, default 1 (below min: upside down)'),
        detail: num('0.002 (every wiggle, many keys) – 0.08 (the corners), default 0.01'),
        blend: { anyOf: [{ type: 'null' }, obj({ lane: str('another analysis lane'), mode: { type: 'string', enum: ['ADD', 'MULT', 'MAX'] }, amount: num('0–1, default 0.5') }, ['lane'])], description: 'the BLEND LAYER; null for none; left out, CURVE LAB\'s own when it is on this lane' },
      }, ['lane']),
      shape: str('an easing or a shape of get_curve_lab: easeOutCubic, Punch, Breath, Strobe, "★ My hit" …'),
      bezier: BEZIER,
      points: POINTS,
      lanes: { type: 'array', items: { type: 'string' }, description: 'lane ids or names' },
      parameter: str('a parameter\'s label or id: all its components'),
      from: num('span start, beats'), to: num('span end, beats'),
      section: { anyOf: [{ type: 'number' }, { type: 'string' }], description: 'a section: zero-based index, or a name (its first)' },
      span: { type: 'string', enum: ['loop', 'keyframes'], description: 'the loop\'s I → O, or the range drawn in KEYFRAMES' },
      keys: { type: 'array', items: { type: 'number' }, description: 'beats of keys on the lanes, instead of a span: the segment each one starts takes the shape' },
      peak: num('the height a stamped shape goes to, 0–1, default 1'),
      preview: bool('plan only: nothing is written'),
    }),
    run: async (a) => {
      only(a, ['behavior', 'shape', 'bezier', 'points', 'lanes', 'parameter', 'from', 'to', 'section', 'span', 'keys', 'peak', 'preview']);
      if (!E.A || !E.songId) throw new Error('open a song first (one with an analysis)');
      const songId = E.songId, A = E.A;
      const said = ['behavior', 'shape', 'bezier', 'points'].filter((k) => a[k] !== undefined);
      if (said.length !== 1) throw new Error('say what to apply one way: behavior, shape, bezier or points');
      const onKeys = a.keys !== undefined;
      if (onKeys && ['from', 'to', 'section', 'span'].some((k) => a[k] !== undefined)) throw new Error('give the span one way: from / to, section, span or keys');
      const bake = a.behavior !== undefined ? await behaviorArg(a.behavior) : null;
      const payload: CurvePayload | null = bake ? null
        : a.bezier !== undefined ? { kind: 'bezier', name: 'BEZIER', bez: bezierArg(a.bezier, 'bezier') }
          : a.points !== undefined ? { kind: 'points', name: 'CUSTOM', pts: await pointsArg(a.points, 'points') }
            : await shapeNamed(String(a.shape));
      if (a.peak !== undefined && bake) throw new Error('peak is for a shape: a behaviour has behavior.min and behavior.max');
      if (a.peak !== undefined && onKeys) throw new Error('peak is for a stamp over a span: between keys the shape goes from one key\'s value to the next\'s');
      const peak = a.peak === undefined ? 1 : unitArg(a.peak, 'peak');
      const ids = await lanesArg(a);
      const drop = await import('./curveDrop');
      const { applyDropPlan, planBake } = await import('./curveDropWrite');
      const { curveProgress } = await import('./curveTypes');
      const { behaviorConfig, behaviorKeys, GEN_KEY_CAP } = await import('./generator');
      const { processed } = await import('./curves');
      const { constantForTrack } = await import('./parameterGroups');
      const { songEnd } = await import('./keyframes');
      const { MIN_SPAN_BEATS } = await import('./kfGen/span');
      const { onKeyGrid } = await import('./kfSnap');
      const { kfGestureHeld } = await import('./kfView');
      const { groupOfLane, groupPath, laneLocked } = await import('./kfGroups');
      const { planCost } = await import('./kfMoves');
      const where = onKeys ? null : await namedSpan(a);

      // from here nothing waits: what is planned is what is written
      if (E.songId !== songId || E.A !== A) throw new Error('the song changed — ask again');
      if (kfGestureHeld()) throw new Error('not while the pointer holds a gesture in KEYFRAMES — ask again when it lets go');
      const lanes = ids.map((id) => E.kfTracks.find((t) => t.id === id)).filter((t): t is KfTrack => !!t);
      if (!lanes.length) throw new Error('none of those lanes is in the active song');
      const laneName = (t: KfTrack) => t.name.trim() || t.id;
      const locked = lanes.filter((t) => laneLocked(t.id));
      if (locked.length) throw new Error(`${locked.map(laneName).join(', ')} ${locked.length === 1 ? 'sits' : 'sit'} in ${groupPath(groupOfLane(locked[0].id))}, which is LOCKED in KEYFRAMES — unlock it (set_keyframe_group locked:false) first`);

      let plan: DropPlan | null;
      let label: string;
      if (onKeys) {
        if (!payload) throw new Error('a behaviour is baked over a span — from / to, section or span — not onto keys');
        if (!curveProgress(payload)) throw new Error(`${drop.shapeLabel(payload)} has no start and end to follow between two keys — stamp it over a span: from / to, section or span`);
        const starts = startsAt(lanes, a.keys);
        plan = drop.planSegmentShape(E.kfTracks, payload, starts, {}, starts.length > 1 ? 'selection' : 'segment');
        label = `${starts.length} segment${starts.length === 1 ? '' : 's'}`;
      } else {
        const end = songEnd();
        if (where!.from < 0) throw new Error('from is before the song\'s start');
        // (a section, the loop or a range is cut at the song's end; beats typed past it are a mistake worth saying)
        if (a.to !== undefined && where!.to > end + 1e-6) throw new Error(`to (beat ${where!.to}) is past the song's end, beat ${end}`);
        const from = r3(where!.from), to = r3(Math.min(end, where!.to));
        if (!(to - from >= MIN_SPAN_BEATS - 1e-9)) throw new Error(`the span ${from}–${to} is empty: to must be at least ${MIN_SPAN_BEATS} beat after from`);
        label = where!.label;
        if (bake) {
          // the lane's curve as CURVE LAB computes it, with this call's own points and blend over its settings
          const c = { ...behaviorConfig(bake.spec), ...bake.own };
          const curve = processed(bake.spec.lane, bake.blend ?? { lane: 'none', mode: 'ADD', amt: 0 }, bake.spec.lane, c);
          const keys = behaviorKeys(A, bake.spec, { from, to }, curve);
          if (!keys.length) throw new Error(`${bake.spec.lane} has nothing to bake there`);
          const name = a.section !== undefined ? label.replace(/ \(section \d+\)$/, '') : label === `beats ${where!.from}–${where!.to}` ? 'a span' : label;
          plan = together(lanes.map((t) => planBake(t, bake.spec, { from, to, name }, keys)), true);
        } else {
          const stamps = lanes.map((t) => drop.planCurveDrop(E.kfTracks, payload!, { trId: t.id, beat: from, value: peak, valueTol: 0, shift: true },
            { totalBeats: end, snap: (b) => onKeyGrid(b, end), stampBeats: to - from, constantOf: (id) => constantForTrack(id) }));
          plan = stamps.every((p) => p) ? together(stamps as DropPlan[], false) : null;
        }
      }
      if (!plan) throw new Error('nothing to write there');
      const planned = plan;
      const heavy = planned.edits.find((ed) => ed.keys.length > GEN_KEY_CAP);
      if (heavy) throw new Error(`${laneName(lanes.find((t) => t.id === heavy.trId)!)} would hold ${heavy.keys.length.toLocaleString('en-US')} keys, over the ${GEN_KEY_CAP.toLocaleString('en-US')} a lane may — a shorter span or a looser behavior.detail`);

      const wrote = new Set(planned.stamped);
      const rows = planned.edits.map((ed) => { const t = lanes.find((x) => x.id === ed.trId)!; return { t, base: t.keys, keys: ed.keys, written: ed.keys.reduce((n, k) => n + (wrote.has(k) ? 1 : 0), 0) }; });
      const about = { span: planned.span, label, ...(bake ? { blend: bake.blend && { lane: bake.blend.lane, mode: bake.blend.mode, amount: bake.blend.amt } } : {}) };
      if (a.preview === true) {
        const cost = planCost({ writes: rows.map((r) => ({ id: r.t.id, base: r.base, keys: r.keys, written: [] })) });
        return {
          preview: true, ...about, wouldLog: `${planned.label} → ${rows.map((r) => laneName(r.t)).join(', ')}`,
          lanes: rows.map((r) => ({ lane: laneName(r.t), keysBefore: r.base.length, keysAfter: r.keys.length, written: r.written })),
          ...(cost ? { exportCost: { lane: cost.lane, nativeKeys: cost.native, level: cost.level } } : {}),
        };
      }
      const changed = applyDropPlan(planned, undefined, { keepSelection: true });
      return { ...about, changed: changed ? rows.length : 0, lanes: rows.map((r) => ({ lane: laneName(r.t), keys: r.t.keys.length, written: changed ? r.written : 0 })), ...(changed ? {} : { note: 'nothing changed — those lanes play that already' }) };
    },
  },
];
