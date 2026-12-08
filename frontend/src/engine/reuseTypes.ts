/** Portable reuse data. Type-only dependencies keep this safe in codecs and workers. */
import type { KfTrack, NotchComponentBinding, ParameterGroup, ParameterKind } from './state';
import type { SpanClip } from './kfGen/span';
import type { Mapping } from './routing';
import type { NotchProfile } from './notchProfiles';

export type ReuseLibraryScope = 'project' | 'device';
export type ReuseEntryKind = 'move' | 'template';
export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };
export interface SavedMove { id: string; version: 1; name: string; createdAt: number; updatedAt: number; clip: MoveClip; preview?: number[] }
export interface MoveClip { v: 1; source: 'range' | 'selection' | 'parameter'; frame: { from: 0; to: number; sectionOffset: number }; lanes: MoveClipLane[]; groups: MoveClipGroup[] }
export interface MoveClipLane { id: string; name: string; unit: string; color?: string; extent: { from: number; to: number }; clip: SpanClip | null }
export interface MoveClipGroup { id: string; label: string; kind: ParameterKind; linkKeyEdits: boolean; components: { laneId: string; label: string; index: number }[] }
export interface LaneSnapshot {
  id: string; name: string; createdAt: number;
  scope: { kind: 'lane'; trackId: string } | { kind: 'parameter'; groupId: string } | { kind: 'song' };
  tracks: KfTrack[]; groups: ParameterGroup[];
  constants?: { trackId: string; value: number }[];
  laneOwner?: { groupId: string; componentId: string };
}
export interface TemplateRoute { id: string; sourceLaneId?: string; sourceKey: string; sourceName: string; route: Omit<Mapping, 'id' | 'curve' | 'songId'> }
export interface TemplateBinding { id: string; sourceLaneId: string; controlName: string; controlGroup?: string; notchBinding?: NotchComponentBinding; layerName?: string; choices?: { name: string; kind?: number }[]; excluded?: boolean; asVariable?: boolean }
export interface SongTemplate { id: string; version: 1; name: string; createdAt: number; updatedAt: number; tracks: KfTrack[]; groups: ParameterGroup[]; profiles: NotchProfile[]; routes: TemplateRoute[]; bindings: TemplateBinding[]; includesKeys: boolean }
export interface PendingTemplateBinding { id: string; templateId: string; trackId: string; binding: TemplateBinding; reason: string }
export interface ReuseSourceRef { kind: 'move' | 'template' | 'generator' | 'snapshot'; id?: string; version: number; name: string }
export interface ReuseApplication { id: string; createdAt: number; source: ReuseSourceRef; trackMap: Record<string, string>; recipe: { version: 1; kind: ReuseSourceRef['kind']; payload: JsonValue; options: JsonValue }; materializedHash?: string }
export interface ProjectReuseLibrary { schema: 1; moves: SavedMove[]; templates: SongTemplate[] }
export interface SongReuseData { snapshots: LaneSnapshot[]; applications: ReuseApplication[]; pendingBindings?: PendingTemplateBinding[] }

export const REUSE_SNAPSHOT_CAP = 20;
export const REUSE_APPLICATION_CAP = 128;
export const REUSE_APPLICATION_BYTES = 8 * 1024 * 1024;
export const REUSE_FILE_BYTES = 32 * 1024 * 1024;
export const REUSE_ENTRY_KEY_CAP = 200_000;
export const REUSE_LIBRARY_KEY_CAP = 1_000_000;
