/** The automation entry point uses the panel's generator path and commits one scoped edit. */
import { E, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { useProject } from './projectStore';
import { generatorDef, unmetNeed } from './kfGen/registry';
import { blendKeys } from './kfGen/blend';
import { currentRange, emptyReason, GEN_KEY_CAP, genContext, generatorRequestState, previewKeys } from './generator';
import { generatorWorkEstimate, validatedGeneratorParams } from './generatorRequest';
import { reuseCostForSongs, reuseCostSignature } from './reuseCostContext';
import { applyReuseTransaction } from './reuseTransactions';
import { retainApplications } from './reuseLibraryStore';
import { validateRouteResponse } from './routeResponse';
import { totalBeats } from './notes';
import type { CurvePayload } from './curveTypes';
import type { JsonValue, ReuseApplication } from './reuseTypes';
import { kfGestureHeld } from './kfView';
import { sampleKeys } from './parameterEvaluation';
import { groupOfLane, groupPath, laneLocked } from './kfGroups';

/** A preview's keys come back whole up to this many; more, and the curve alone says what it does [0.31.0]. */
export const PREVIEW_KEY_LIMIT = 2000;
const PREVIEW_POINTS = 128, PREVIEW_POINTS_MAX = 1024;

function generatorFingerprint(): string {
  if (!E.songId) return 'no song';
  const d = songDataFor(E.songId);
  const app = useApp.getState();
  return JSON.stringify({ project: useProject.getState().path, song: E.songId, order: useApp.getState().songs.map(s => s.id),
    tracks: E.kfTracks, groups: d.paramGroups, presets: d.lightactPresets, reuse: d.reuse, tempo: d.tempoMap,
    timing: E.A && { beatDur: E.A.beatDur, totalBeats: E.A.totalBeats, tempoMap: E.A.tempoMap, sections: E.A.sections },
    laneCfg: E.laneCfg, blend: { selLane: app.selLane, lane: app.blendLane, mode: app.blendMode, amount: app.blendAmt },
    cues: E.cues, bands: E.bands, lyrics: d.lyrics, cost: reuseCostSignature() });
}

function frozenCurve(value: unknown): CurvePayload {
  const r = validateRouteResponse({ version: 1, enabled: true, shape: { kind: 'curve', payload: value }, min: 0, max: 1, invert: false, deadband: 0 });
  if (!r.ok || r.response.shape.kind !== 'curve') throw new Error(r.ok ? 'expected a curve shape' : r.error);
  return r.response.shape.payload;
}

export function prepareMcpGenerator(args: Record<string, unknown>) {
  if (kfGestureHeld()) throw new Error('finish the current keyframe gesture before preparing a generator');
  if (!E.songId || !E.A) throw new Error('activate an analysed song first');
  if (typeof args.generator !== 'string') throw new Error('generator must be an id from get_generators');
  const def = generatorDef(args.generator);
  if (!def) throw new Error(`unknown generator: ${args.generator}`);
  if (args.track !== undefined && typeof args.track !== 'string') throw new Error('track must be a lane id or exact name');
  const ref = String(args.track ?? useApp.getState().kfSel);
  const exact = E.kfTracks.find(t => t.id === ref);
  const named = E.kfTracks.filter(t => t.name.toLowerCase() === ref.toLowerCase());
  const tr = exact ?? (named.length === 1 ? named[0] : undefined);
  if (!tr) throw new Error('pick an unambiguous KEYFRAMES lane by id');
  const mode = args.rangeMode ?? 'section';
  if (mode !== 'section' && mode !== 'loop' && mode !== 'range') throw new Error('rangeMode must be section, loop, or range');
  const blend = args.blend ?? 'replace';
  if (blend !== 'replace' && blend !== 'add' && blend !== 'multiply') throw new Error('blend must be replace, add, or multiply');
  const points = args.previewPoints ?? PREVIEW_POINTS;
  if (typeof points !== 'number' || !Number.isInteger(points) || points < 2 || points > PREVIEW_POINTS_MAX) throw new Error(`previewPoints must be a whole number from 2 to ${PREVIEW_POINTS_MAX}`);
  const initial = generatorRequestState(def.id, {});
  initial.rangeMode = mode;
  let range = currentRange(initial);
  if (args.from !== undefined || args.to !== undefined) {
    if (typeof args.from !== 'number' || typeof args.to !== 'number' || !Number.isFinite(args.from) || !Number.isFinite(args.to)) throw new Error('from and to must both be finite beats');
    range = { from: args.from, to: args.to };
  }
  if (!range || !(range.to > range.from) || range.from < 0 || range.to > totalBeats() + 1e-6) throw new Error('select a nonempty span inside the song');
  const ctx = genContext(range, tr);
  const params = validatedGeneratorParams(def, args.params ?? {}, ctx, frozenCurve);
  const reason = unmetNeed(def, ctx);
  if (reason) throw new Error(reason);
  const work = generatorWorkEstimate(def, params, ctx);
  if (!Number.isFinite(work) || work > GEN_KEY_CAP) throw new Error(`generator working estimate ${Math.ceil(work).toLocaleString('en-US')} exceeds the ${GEN_KEY_CAP.toLocaleString('en-US')}-key budget — choose a shorter span or slower shape`);
  const state = generatorRequestState(def.id, params);
  const keys = previewKeys(state, range, tr);
  if (!keys.length) throw new Error(emptyReason(state, tr) || 'generator produced no keys');
  const out = blendKeys(tr, keys, range, blend);
  if (out.keys.length > GEN_KEY_CAP) throw new Error('final lane exceeds the 200,000-key cap — nothing changed');
  const next: KfTrack = { ...tr, keys: out.keys };
  const cost = reuseCostForSongs([{ songId: E.songId, tracks: [next] }]);
  const songId = E.songId, analysis = E.A, signature = generatorFingerprint();
  const recipe: ReuseApplication = { id: crypto.randomUUID(), createdAt: Date.now(), source: { kind: 'generator', version: 1, id: def.id, name: def.name },
    trackMap: { [tr.id]: tr.id }, recipe: { version: 1, kind: 'generator', payload: { generator: def.id, params } as JsonValue, options: { range: { from: range.from, to: range.to }, blend, trackId: tr.id } } };
  const retained = retainApplications([...(songDataFor(songId).reuse?.applications ?? []), recipe]);
  const changed = JSON.stringify(tr.keys) !== JSON.stringify(next.keys);
  const summary = { songId, trackId: tr.id, generator: def.id, range, blend, generatedKeys: keys.length, finalKeys: out.keys.length, cost, changed, droppedRecipes: retained.dropped };
  // what the preview would write, to judge a setting without applying it: the generated keys ([beat, value, mode?]) when
  // there are few enough, and the lane as it would play after the blend, sampled evenly over the range (before → after)
  const smooth = tr.smooth !== false, step = (range.to - range.from) / (points - 1);
  const preview = {
    keys: keys.length <= PREVIEW_KEY_LIMIT ? keys.map(k => [...k]) : null,
    ...(keys.length > PREVIEW_KEY_LIMIT && { keysOmitted: `${keys.length.toLocaleString('en-US')} keys, over the ${PREVIEW_KEY_LIMIT.toLocaleString('en-US')} a preview returns — the curve shows them; ask for a shorter span to read the keys` }),
    curve: { from: range.from, to: range.to, smooth, points: Array.from({ length: points }, (_, i) => { const b = i === points - 1 ? range.to : range.from + i * step; return [b, sampleKeys(tr.keys, b, smooth), sampleKeys(out.keys, b, smooth)]; }), columns: ['beat', 'before', 'after'] },
  };
  return { data: { next, recipe }, summary, preview, apply: (allowOverLimit: boolean) => {
    if (kfGestureHeld()) throw new Error('finish the current keyframe gesture before applying a generator');
    if (E.songId !== songId || E.A !== analysis || generatorFingerprint() !== signature) throw new Error('preview is stale — prepare it again');
    if (cost.overLimit && !allowOverLimit) throw new Error('export cost is over the limit — review it and set allowOverLimit:true to materialize');
    if (!changed) return { ...summary, changed: false };
    if (laneLocked(tr.id)) throw new Error(`${tr.name.trim() || 'this lane'} sits in ${groupPath(groupOfLane(tr.id))}, which is LOCKED in KEYFRAMES — unlock it (set_keyframe_group locked:false) first`);
    const result = applyReuseTransaction({ label: `GENERATOR ${def.name}`, scope: { songs: [{ songId, trackIds: [tr.id], reuse: true }] },
      apply: () => {
        const current = songDataFor(songId), target = current.kfTracks.find(t => t.id === tr.id)!;
        target.keys = next.keys.map(k => [...k]);
        current.reuse = { ...(current.reuse ?? { snapshots: [], applications: [] }), applications: retained.applications };
      }, log: `GENERATOR › ${def.name} wrote ${keys.length.toLocaleString('en-US')} keys to ${tr.name} — ${cost.label}` });
    if (result.error) throw new Error(result.error);
    return { ...summary, changed: result.changed };
  } };
}
