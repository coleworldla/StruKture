import type { KfTrack, ParameterGroup } from './state';

/** Native identities are strings in saved work; they never mean a layer/column index. */
export type ResolumeId = string;
export type ResolumeValue = number | boolean | string;
export type ResolumeOwnerKind = 'clip' | 'layer' | 'composition' | 'effect';
export interface ResolumeOwner { kind: ResolumeOwnerKind; id: ResolumeId }
export interface ResolumeParameter {
  id: ResolumeId;
  owner: ResolumeOwner;
  propertyPath: string;
  name: string;
  label: string;
  valueType: string;
  value: ResolumeValue;
  min?: number;
  max?: number;
  options?: ResolumeValue[];
  units?: string;
  /** Arena display units only; native samples continue to use min/max without this multiplier. */
  displayMultiplier?: number;
  static: boolean;
  supported: boolean;
  unavailableReason?: string;
  /** Linked to a dashboard dial in Arena (phase source "dashboard"): the dial's parameter id, and where it is.
   *  A transfer keys that dial — and with it everything Arena links to it. */
  dashboardDialId?: ResolumeId;
  dashboardDial?: string;
}
export interface ResolumeColumn { id: ResolumeId; name: string; index: number }
export interface ResolumeLayer { id: ResolumeId; name: string; index: number; parameterIds: ResolumeId[]; effectIds: ResolumeId[] }
export interface ResolumeClip {
  id: ResolumeId; name: string; index: number; deckId: ResolumeId;
  layerId: ResolumeId; columnId: ResolumeId; layerName: string; columnName: string; layerIndex: number; columnIndex: number;
  durationSec: number; transportType: string; schedulable: boolean; unavailableReason?: string;
  /** not on Arena's Timeline transport (BPM Sync, Denon …): StruKture triggers it at its block and clears it after; Arena plays it in its own transport */
  trigger?: boolean;
  positionParameterId?: ResolumeId; directionParameterId?: ResolumeId; transportTypeParameterId?: ResolumeId;
  parameterIds: ResolumeId[]; effectIds: ResolumeId[];
}
export interface ResolumeEffect {
  id: ResolumeId; name: string; index: number; ownerKind: 'clip' | 'layer' | 'composition'; ownerId: ResolumeId;
  path: string; parameterIds: ResolumeId[]; bypassParameterId?: ResolumeId;
}
export interface ResolumeCatalog {
  compositionId: ResolumeId; name: string; deckId: ResolumeId; deckName: string;
  decks: { id: ResolumeId; name: string; selected: boolean }[];
  layers: ResolumeLayer[]; columns: ResolumeColumn[]; clips: ResolumeClip[]; effects: ResolumeEffect[]; parameters: ResolumeParameter[];
  fetchedAt: number;
}
export interface ResolumeTimelineRow { id: string; name: string; layerId?: ResolumeId; layerName?: string }
export interface ResolumeClipPlacement {
  id: string; rowId: string; clipId: ResolumeId; layerId: ResolumeId; columnId: ResolumeId; deckId: ResolumeId;
  name: string; layerName: string; columnName: string; layerIndex: number; columnIndex: number;
  startSec: number; endSec: number; sourceInSec: number; loop: boolean; muted?: boolean;
}
export interface ResolumeEffectWindow { id: string; effectId: ResolumeId; name: string; startSec: number; endSec: number; muted?: boolean }
export interface ResolumeTimelineBinding {
  id: string;
  /** Clip placement id, or layer:<id> / effect:<id> / composition:<id> for song-wide controls. */
  scopeId: string;
  owner: ResolumeOwner;
  propertyPath: string;
  label: string;
  valueType: string;
  min?: number; max?: number; options?: ResolumeValue[];
  trackIds: string[];
  groupId: string;
  staticGuard: true;
  /** the parameter the lane was made for, when it keys something else — the dashboard dial that parameter follows */
  source?: { owner: ResolumeOwner; propertyPath: string };
  /** the name of the effect that owns that parameter, to find it again if Arena gives the effect a new id */
  ownerName?: string;
}
export interface ResolumeSongTimeline {
  schema: 1;
  deckId: ResolumeId;
  rows: ResolumeTimelineRow[];
  placements: ResolumeClipPlacement[];
  effectWindows: ResolumeEffectWindow[];
  bindings: ResolumeTimelineBinding[];
}
export interface ResolumeNativeSnapshot {
  connected: boolean; connecting: boolean; armed: boolean; generation: number; positionSec: number; playing: boolean; error: string;
  /** bumped when Arena's parameters change under LIVE without invalidating the program (a keyed blend mode's own parameters) */
  catalogRevision?: number;
  arming?: boolean; disarming?: boolean; programReady?: boolean; sentFrames?: number;
  composition?: unknown; parameters?: Record<string, unknown>; phaseSources?: Record<string, string>;
  /** the phase-source answers in full — a dashboard-linked parameter's carries its dial number */
  phaseMetadata?: Record<string, unknown>;
}
export interface ResolumeProgramTrack { parameterId: string; samples: ResolumeValue[]; sampleRate: 60; step: boolean }
export interface ResolumeProgramPlacement {
  id: string; kind: 'clip' | 'composition-effect'; startSec: number; endSec: number;
  clipId?: string; layerId?: string; effectId?: string;
  positionParameterId?: string; directionParameterId?: string; transportTypeParameterId?: string; bypassParameterId?: string;
  /** a clip that is triggered and cleared, not positioned frame by frame */
  trigger?: boolean;
  tracks: ResolumeProgramTrack[]; muted?: boolean;
}
export interface ResolumeNativeProgram {
  generation: number; deckId: string; durationSec: number;
  placements: ResolumeProgramPlacement[];
  globals?: ResolumeProgramTrack[];
}
export const emptyResolumeTimeline = (): ResolumeSongTimeline => ({ schema: 1, deckId: '', rows: [], placements: [], effectWindows: [], bindings: [] });

const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown): string => typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
const nonnegative = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;
const values = (v: unknown): ResolumeValue[] | undefined => Array.isArray(v) && v.every(x => typeof x === 'string' || typeof x === 'boolean' || typeof x === 'number' && Number.isFinite(x)) ? [...v] : undefined;
const ownerKinds = new Set<ResolumeOwnerKind>(['clip', 'layer', 'composition', 'effect']);

/** Additive codec. Missing Arena targets retain identities for explicit repair after reconnect. */
export function sanitizeResolumeTimeline(value: unknown, tracks: readonly KfTrack[], groups?: readonly ParameterGroup[]): ResolumeSongTimeline | undefined {
  if (!object(value) || value.schema !== 1) return undefined;
  const out = emptyResolumeTimeline();
  out.deckId = str(value.deckId);
  const unique = <T extends { id: string }>(items: T[]): T[] => { const seen = new Set<string>(); return items.filter(x => !!x.id && !seen.has(x.id) && !!seen.add(x.id)); };
  out.rows = unique((Array.isArray(value.rows) ? value.rows : []).filter(object).map(r => ({ id: str(r.id), name: str(r.name), ...(str(r.layerId) ? { layerId: str(r.layerId), layerName: str(r.layerName) } : {}) })));
  const rows = new Set(out.rows.map(r => r.id));
  out.placements = unique((Array.isArray(value.placements) ? value.placements : []).filter(object).filter(p => rows.has(str(p.rowId)) && str(p.clipId) && str(p.layerId) && nonnegative(p.startSec) && nonnegative(p.endSec) && p.endSec > p.startSec).map(p => ({
    id: str(p.id), rowId: str(p.rowId), clipId: str(p.clipId), layerId: str(p.layerId), columnId: str(p.columnId), deckId: str(p.deckId),
    name: str(p.name), layerName: str(p.layerName), columnName: str(p.columnName), layerIndex: Number(p.layerIndex) || 0, columnIndex: Number(p.columnIndex) || 0,
    startSec: p.startSec as number, endSec: p.endSec as number, sourceInSec: nonnegative(p.sourceInSec) ? p.sourceInSec : 0, loop: !!p.loop, muted: !!p.muted,
  })));
  out.effectWindows = unique((Array.isArray(value.effectWindows) ? value.effectWindows : []).filter(object).filter(w => str(w.effectId) && nonnegative(w.startSec) && nonnegative(w.endSec) && w.endSec > w.startSec).map(w => ({ id: str(w.id), effectId: str(w.effectId), name: str(w.name), startSec: w.startSec as number, endSec: w.endSec as number, muted: !!w.muted })));
  const trackIds = new Set(tracks.map(t => t.id));
  const groupIds = groups ? new Set(groups.map(g => g.id)) : null;
  out.bindings = unique((Array.isArray(value.bindings) ? value.bindings : []).filter(object).filter(b => object(b.owner) && ownerKinds.has(b.owner.kind as ResolumeOwnerKind) && str(b.owner.id) && str(b.scopeId) && str(b.propertyPath) && Array.isArray(b.trackIds)).map(b => ({
    id: str(b.id), scopeId: str(b.scopeId), owner: { kind: (b.owner as Record<string, unknown>).kind as ResolumeOwnerKind, id: str((b.owner as Record<string, unknown>).id) },
    propertyPath: str(b.propertyPath), label: str(b.label), valueType: str(b.valueType), trackIds: (b.trackIds as unknown[]).map(str).filter(id => trackIds.has(id)),
    groupId: str(b.groupId), staticGuard: true as const,
    ...(object(b.source) && object(b.source.owner) && ownerKinds.has(b.source.owner.kind as ResolumeOwnerKind) && str(b.source.owner.id) && str(b.source.propertyPath)
      ? { source: { owner: { kind: b.source.owner.kind as ResolumeOwnerKind, id: str(b.source.owner.id) }, propertyPath: str(b.source.propertyPath) } } : {}),
    ...(str(b.ownerName) ? { ownerName: str(b.ownerName) } : {}),
    ...(typeof b.min === 'number' && Number.isFinite(b.min) ? { min: b.min } : {}), ...(typeof b.max === 'number' && Number.isFinite(b.max) ? { max: b.max } : {}), ...(values(b.options) ? { options: values(b.options) } : {}),
  })).filter(b => b.trackIds.length > 0 && (!groupIds || groupIds.has(b.groupId))));
  return out;
}
