/** Shared UI/MCP actions. Planning is read-only; materialization and its detached recipe are one scoped transaction. */
import { allSongData, E, type KfTrack } from './state';
import { captureMove, prepareMove, reuseSongFingerprint, type MoveCaptureSource, type MovePlacement, type PreparedMove, type ReuseRefusal, type ReuseSongContext } from './movesLibrary';
import { captureSnapshot, prepareSnapshot, type PreparedSnapshot } from './snapshots';
import { emptyReuseLibrary, getReuseLibrary, loadDeviceReuseLibrary, parseReuseLibrary, retainApplications, setDeviceReuseLibrary, setProjectReuseLibrary, useReuseLibrary, validateSongReuse } from './reuseLibraryStore';
import { applyReuseTransaction } from './reuseTransactions';
import { reuseCopy, validateReuseLibrary } from './reuseValidation';
import { REUSE_SNAPSHOT_CAP, type JsonValue, type LaneSnapshot, type ProjectReuseLibrary, type ReuseApplication, type ReuseEntryKind, type ReuseLibraryScope, type SavedMove, type SongReuseData } from './reuseTypes';
import { reuseCostForSongs, reuseCostSignature } from './reuseCostContext';
import type { ReuseExportCost } from './reuseCost';
import { useProject } from './projectStore';
import { kfGestureHeld, kfGridDiv } from './kfView';
import { useApp } from '@/store/app';
import { sampleKeys } from './parameterEvaluation';
import { applyTempoMap } from './tempoMap';
import { lockedLaneNames, lockedLanesChanged } from './kfGroups';

export interface ReuseActionResult { changed: boolean; error?: string; warnings?: string[]; dropped?: string[]; cost?: ReuseExportCost }
export interface CostedReusePlan<P> { plan: P; cost: ReuseExportCost; costSignature: string; projectSignature: string; dataSignature: string; contextOptions: { snap?: boolean; grid?: number } }
export type CostedMovePlan = CostedReusePlan<PreparedMove>;
export type CostedSnapshotPlan = CostedReusePlan<PreparedSnapshot>;
const freshId = (prefix: string) => `${prefix}_${globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`}`;
const refused = (error: string): ReuseActionResult => ({ changed: false, error });
const nameValid = (name: string) => typeof name === 'string' && name.trim().length > 0 && name.length <= 1024;
const projectSignature = () => { const s = useProject.getState(); return JSON.stringify([s.path, s.name, s.rev, useReuseLibrary.getState().rev]); };
const dataSignature = (songId: string) => { const d = allSongData().get(songId); return JSON.stringify([d?.reuse, d?.lightactPresets]); };
const blockedGesture = () => kfGestureHeld() ? 'Finish the current keyframe gesture before changing saved work.' : null;

export function reuseSongContext(songId: string, options: { snap?: boolean; grid?: number } = {}): ReuseSongContext | ReuseRefusal {
  const d = allSongData().get(songId), song = useApp.getState().songs.find((s) => s.id === songId);
  if (!d || !song) return { refused: 'The song is no longer in this project.' };
  let analysis = songId === E.songId ? E.A ?? d.analysis : d.analysis;
  // An inactive song may still hold its cached raw grid. Loading it applies its saved tempo/section edits;
  // preparation needs that same played view without activating the song or mutating the cached analysis.
  if (songId !== E.songId && analysis) {
    analysis = { ...analysis, sections: d.sections ?? analysis.sections };
    if (d.tempoMap?.length) {
      try { applyTempoMap(analysis, d.tempoMap); } catch (e) { return { refused: `The song's tempo map cannot be read: ${(e as Error).message}` }; }
    }
  }
  const end = analysis?.totalBeats ?? ((song.dur ?? 0) > 0 && song.bpm ? song.dur! * song.bpm / 60 : 0);
  return { songId, tracks: songId === E.songId ? E.kfTracks : d.kfTracks, groups: songId === E.songId ? E.paramGroups : d.paramGroups,
    songEnd: Math.round(end * 1000) / 1000, analysis, snap: options.snap ?? useApp.getState().kfSnap, grid: options.grid ?? kfGridDiv() };
}

function costed<P extends PreparedMove | PreparedSnapshot>(plan: P, tracks: readonly KfTrack[], options: { snap?: boolean; grid?: number }): CostedReusePlan<P> {
  return { plan, cost: reuseCostForSongs([{ songId: plan.songId, tracks, groups: plan.groups }]), costSignature: reuseCostSignature(), projectSignature: projectSignature(), dataSignature: dataSignature(plan.songId), contextOptions: { ...options } };
}
export function prepareMoveForSong(songId: string, move: SavedMove, placement: MovePlacement, options: { snap?: boolean; grid?: number } = {}): CostedMovePlan | ReuseRefusal {
  const valid = validateReuseLibrary({ schema: 1, moves: [move], templates: [] }); if (!valid.ok) return { refused: valid.error };
  const c = reuseSongContext(songId, options); if ('refused' in c) return c;
  const plan = prepareMove(c, valid.data.moves[0], placement); if ('refused' in plan) return plan;
  const ids = new Set(plan.writes.map((w) => w.id));
  return costed(plan, plan.tracks.filter((t) => ids.has(t.id)), options);
}
export function prepareSnapshotForSong(songId: string, snapshot: LaneSnapshot): CostedSnapshotPlan | ReuseRefusal {
  const valid = validateSongReuse({ snapshots: [snapshot], applications: [] }); if (!valid.ok) return { refused: valid.error };
  const c = reuseSongContext(songId); if ('refused' in c) return c;
  const plan = prepareSnapshot(c, valid.data.snapshots[0]); if ('refused' in plan) return plan;
  const ids = new Set(plan.trackIds);
  return costed(plan, plan.tracks.filter((t) => ids.has(t.id)), {});
}

function checkPlan<P extends PreparedMove | PreparedSnapshot>(prepared: CostedReusePlan<P>, allowOverLimit = false): string | null {
  const held = blockedGesture(); if (held) return held;
  const c = reuseSongContext(prepared.plan.songId, prepared.contextOptions);
  if ('refused' in c) return c.refused;
  if (projectSignature() !== prepared.projectSignature || dataSignature(c.songId) !== prepared.dataSignature || reuseSongFingerprint(c) !== prepared.plan.fingerprint || reuseCostSignature() !== prepared.costSignature) return 'The song, project, or export settings changed. Preview the plan again.';
  if (prepared.cost.overLimit && !allowOverLimit) return 'Acknowledge the estimated export limit before applying this plan.';
  return null;
}
function nextApplication(songId: string, application: ReuseApplication): { data: SongReuseData; dropped: string[] } {
  const previous = allSongData().get(songId)!.reuse ?? { snapshots: [], applications: [] };
  const retained = retainApplications([...previous.applications, application]);
  const valid = validateSongReuse({ ...previous, applications: retained.applications });
  if (!valid.ok) throw new Error(valid.error);
  return { data: valid.data, dropped: retained.dropped };
}
function makeApplication(kind: 'move' | 'snapshot', source: SavedMove | LaneSnapshot, map: Record<string, string>, options: unknown): ReuseApplication {
  return { id: freshId('apply'), createdAt: Date.now(), source: { kind, id: source.id, version: 1, name: source.name }, trackMap: { ...map }, recipe: { version: 1, kind, payload: reuseCopy(source) as unknown as JsonValue, options: reuseCopy(options) as JsonValue } };
}
const droppedNote = (names: readonly string[]) => names.length ? ` · older saved recipes dropped: ${names.join(', ')}` : '';

export function applyPreparedMove(prepared: CostedMovePlan, options: { allowOverLimit?: boolean } = {}): ReuseActionResult {
  const error = checkPlan(prepared, options.allowOverLimit); if (error) return refused(error);
  const p = prepared.plan;
  const warnings = [...p.warnings, ...p.unplaced.map((l) => `${l.name}: ${l.reason}`)];
  if (!p.writes.length) return { changed: false, warnings, cost: prepared.cost };
  // a LOCKED KEYFRAMES group's lane takes no placed move [0.49.0] — in that song, by that song's own groups
  const locked = lockedLaneNames(p.songId, p.writes.map((w) => w.id));
  if (locked.length) return refused(`${locked.join(', ')} ${locked.length === 1 ? 'sits' : 'sit'} in a LOCKED KEYFRAMES group — unlock it first`);
  try {
    const next = nextApplication(p.songId, makeApplication('move', p.move, p.trackMap, p.placement));
    const result = applyReuseTransaction({ label: `place move · ${p.move.name}`, scope: { songs: [{ songId: p.songId, trackIds: p.writes.map((w) => w.id), reuse: true }] },
      log: `placed ${p.move.name} · ${p.writes.length} lanes · ${p.placements.length} placements${warnings.length ? ` · ${warnings.join('; ')}` : ''}${droppedNote(next.dropped)}`,
      apply: () => {
        const d = allSongData().get(p.songId)!;
        const tracks = p.songId === E.songId ? E.kfTracks : d.kfTracks;
        const writes = new Map(p.writes.map((w) => [w.id, w.keys]));
        for (const tr of tracks) { const keys = writes.get(tr.id); if (keys) tr.keys = reuseCopy(keys); }
        d.kfTracks = tracks; d.reuse = next.data;
      } });
    return { ...result, warnings, dropped: next.dropped, cost: prepared.cost };
  } catch (e) { return refused((e as Error).message); }
}

export function applyPreparedSnapshot(prepared: CostedSnapshotPlan, options: { allowOverLimit?: boolean } = {}): ReuseActionResult {
  const error = checkPlan(prepared, options.allowOverLimit); if (error) return refused(error);
  const p = prepared.plan, warnings = p.skipped.map((l) => `${l.name}: ${l.reason}`);
  if (!p.hasChanges) return { changed: false, warnings, cost: prepared.cost };
  // a snapshot that would change or remove a LOCKED KEYFRAMES group's lane is refused [0.49.0]
  const locked = lockedLanesChanged(p.songId, p.tracks);
  if (locked.length) return refused(`restoring it would change ${locked.join(', ')}, in a LOCKED KEYFRAMES group — unlock it first`);
  try {
    const map = Object.fromEntries(p.trackIds.map((id) => [id, id]));
    const next = nextApplication(p.songId, makeApplication('snapshot', p.snapshot, map, { scope: p.snapshot.scope }));
    const result = applyReuseTransaction({ label: `restore snapshot · ${p.snapshot.name}`, scope: { songs: [{ songId: p.songId, ...(p.layout ? { layout: true } : { trackIds: p.trackIds }), groups: p.groupChanges, reuse: true }] },
      log: `restored ${p.snapshot.name} · ${p.changed.length} changed · ${p.added.length} added · ${p.removed.length} removed${warnings.length ? ` · ${warnings.join('; ')}` : ''}${droppedNote(next.dropped)}`,
      apply: () => {
        const d = allSongData().get(p.songId)!, touched = new Set(p.trackIds);
        const current = new Map((p.songId === E.songId ? E.kfTracks : d.kfTracks).map((t) => [t.id, t]));
        // a lane keeps the KEYFRAMES group it is in now [0.49.0]; one brought back keeps its group when that is still there
        const groups = new Set((p.songId === E.songId ? E.kfGroups : d.kfGroups ?? []).map((g) => g.id));
        const home = (t: KfTrack): KfTrack => {
          const c = reuseCopy(t), now = current.get(t.id);
          const g = now ? now.group : t.group && groups.has(t.group) ? t.group : undefined;
          if (g) c.group = g; else delete c.group;
          return c;
        };
        d.kfTracks = p.tracks.map((t) => touched.has(t.id) || !current.has(t.id) ? home(t) : current.get(t.id)!);
        if (p.groupChanges) d.paramGroups = reuseCopy(p.groups);
        d.reuse = next.data;
        if (E.songId === p.songId) { E.kfTracks = d.kfTracks; if (p.groupChanges) E.paramGroups = d.paramGroups; }
      } });
    return { ...result, warnings, dropped: next.dropped, cost: prepared.cost };
  } catch (e) { return refused((e as Error).message); }
}

export function takeSnapshot(songId: string, scope: LaneSnapshot['scope'], name: string): ReuseActionResult & { snapshot?: LaneSnapshot } {
  const held = blockedGesture(); if (held) return refused(held);
  if (!nameValid(name)) return refused('Give the snapshot a name.');
  const c = reuseSongContext(songId); if ('refused' in c) return refused(c.refused);
  const snapshot = captureSnapshot(c, scope, { id: freshId('snapshot'), name: name.trim(), createdAt: Date.now() });
  if ('refused' in snapshot) return refused(snapshot.refused);
  const previous = allSongData().get(songId)!.reuse ?? { snapshots: [], applications: [] };
  const list = [...previous.snapshots, snapshot].sort((a, b) => a.createdAt - b.createdAt);
  const count = Math.max(0, list.length - REUSE_SNAPSHOT_CAP), dropped = list.slice(0, count).map((s) => s.name);
  const valid = validateSongReuse({ ...previous, snapshots: list.slice(count) }); if (!valid.ok) return refused(valid.error);
  const cost = reuseCostForSongs([{ songId, tracks: snapshot.tracks, groups: c.groups }]);
  const result = applyReuseTransaction({ label: `snapshot · ${snapshot.name}`, scope: { songs: [{ songId, reuse: true }] }, log: `saved snapshot ${snapshot.name}${dropped.length ? ` · oldest snapshot dropped: ${dropped.join(', ')}` : ''}`, apply: () => { allSongData().get(songId)!.reuse = valid.data; } });
  return { ...result, dropped, cost, ...(result.changed && { snapshot }) };
}

export function renameSnapshot(songId: string, id: string, name: string): ReuseActionResult {
  if (!nameValid(name)) return refused('Give the snapshot a name.');
  const d = allSongData().get(songId), snapshot = d?.reuse?.snapshots.find((s) => s.id === id);
  if (!d?.reuse || !snapshot) return refused('The snapshot no longer exists.');
  return applyReuseTransaction({ label: `rename snapshot · ${name.trim()}`, scope: { songs: [{ songId, reuse: true }] }, apply: () => { d.reuse = { ...d.reuse!, snapshots: d.reuse!.snapshots.map((s) => s.id === id ? { ...s, name: name.trim() } : s) }; } });
}
export function deleteSnapshot(songId: string, id: string): ReuseActionResult {
  const d = allSongData().get(songId), snapshot = d?.reuse?.snapshots.find((s) => s.id === id);
  if (!d?.reuse || !snapshot) return refused('The snapshot no longer exists.');
  return applyReuseTransaction({ label: `delete snapshot · ${snapshot.name}`, scope: { songs: [{ songId, reuse: true }] }, apply: () => { d.reuse = { ...d.reuse!, snapshots: d.reuse!.snapshots.filter((s) => s.id !== id) }; } });
}

function setLibrary(scope: ReuseLibraryScope, library: ProjectReuseLibrary): void {
  const r = scope === 'device' ? setDeviceReuseLibrary(library) : setProjectReuseLibrary(library); if (!r.ok) throw new Error(r.error);
}
function editLibrary(scope: ReuseLibraryScope, label: string, edit: (library: ProjectReuseLibrary) => ProjectReuseLibrary): ReuseActionResult {
  const held = blockedGesture(); if (held) return refused(held);
  if (scope === 'device') { const loaded = loadDeviceReuseLibrary(); if (!loaded.ok) return refused(loaded.error!); }
  const candidate = validateReuseLibrary(edit(reuseCopy(getReuseLibrary(scope)))); if (!candidate.ok) return refused(candidate.error);
  return applyReuseTransaction({ label, scope: { songs: [], libraries: [scope] }, apply: () => setLibrary(scope, candidate.data) });
}
/** A move's clip and its 33-sample preview, captured from a song as SAVE MOVE does. */
function captureSavedClip(songId: string, source: MoveCaptureSource): Pick<SavedMove, 'clip' | 'preview'> | ReuseRefusal {
  const c = reuseSongContext(songId); if ('refused' in c) return c;
  const clip = captureMove(c, source); if ('refused' in clip) return clip;
  const first = clip.lanes.find((l) => l.clip)?.clip;
  return { clip, ...(first && { preview: Array.from({ length: 33 }, (_, i) => sampleKeys(first.keys, clip.frame.to * i / 32, false)) }) };
}
export function saveMoveToLibrary(songId: string, source: MoveCaptureSource, name: string, scope: ReuseLibraryScope = 'project'): ReuseActionResult & { move?: SavedMove } {
  if (!nameValid(name)) return refused('Give the move a name.');
  const held = blockedGesture(); if (held) return refused(held);
  const captured = captureSavedClip(songId, source); if ('refused' in captured) return refused(captured.refused);
  const now = Date.now(), move: SavedMove = { id: freshId('move'), version: 1, name: name.trim(), createdAt: now, updatedAt: now, ...captured };
  const result = editLibrary(scope, `save move · ${move.name}`, (library) => ({ ...library, moves: [...library.moves, move] }));
  return { ...result, ...(result.changed && { move }) };
}
/**
 * Change a saved move in place [0.31.0]: a new name, and / or its keys captured again from a song (the lanes re-keyed since it
 * was saved) - the id, so every place it is referenced from, stays. One undo step and one LOG line, like SAVE MOVE.
 */
export function updateMoveInLibrary(scope: ReuseLibraryScope, id: string, change: { name?: string; songId?: string; source?: MoveCaptureSource }): ReuseActionResult & { move?: SavedMove } {
  const old = getReuseLibrary(scope).moves.find((m) => m.id === id);
  if (!old) return refused('The move no longer exists.');
  if (change.name !== undefined && !nameValid(change.name)) return refused('Give the move a name.');
  const held = blockedGesture(); if (held) return refused(held);
  const name = change.name?.trim() ?? old.name;
  let content: Pick<SavedMove, 'clip' | 'preview'> = { clip: old.clip, ...(old.preview && { preview: old.preview }) };
  if (change.source) {
    const captured = captureSavedClip(change.songId ?? E.songId ?? '', change.source); if ('refused' in captured) return refused(captured.refused);
    content = captured;
  } else if (name === old.name) return { changed: false, move: old };
  const move: SavedMove = { id: old.id, version: old.version, name, createdAt: old.createdAt, updatedAt: Math.max(Date.now(), old.updatedAt + 1), ...content };
  const result = editLibrary(scope, `${change.source ? 'update' : 'rename'} move · ${name}`, (library) => ({ ...library, moves: library.moves.map((m) => m.id === id ? move : m) }));
  return { ...result, ...(result.changed && { move }) };
}
export function renameReuseEntry(scope: ReuseLibraryScope, kind: ReuseEntryKind, id: string, name: string): ReuseActionResult {
  if (!nameValid(name)) return refused('Give the entry a name.');
  const key = kind === 'move' ? 'moves' : 'templates';
  if (!getReuseLibrary(scope)[key].some((e) => e.id === id)) return refused('The entry no longer exists.');
  return editLibrary(scope, `rename ${kind} · ${name.trim()}`, (lib) => ({ ...lib, [key]: lib[key].map((e) => e.id === id && e.name !== name.trim() ? { ...e, name: name.trim(), updatedAt: Date.now() } : e) }));
}
export function deleteReuseEntry(scope: ReuseLibraryScope, kind: ReuseEntryKind, id: string): ReuseActionResult {
  const key = kind === 'move' ? 'moves' : 'templates', entry = getReuseLibrary(scope)[key].find((e) => e.id === id);
  if (!entry) return refused('The entry no longer exists.');
  return editLibrary(scope, `delete ${kind} · ${entry.name}`, (lib) => ({ ...lib, [key]: lib[key].filter((e) => e.id !== id) }));
}
export function importReuseLibrary(text: string, scope: ReuseLibraryScope = 'project'): ReuseActionResult {
  const parsed = parseReuseLibrary(text); if (!parsed.ok) return refused(parsed.error);
  return editLibrary(scope, 'import reuse library', (lib) => {
    for (const key of ['moves', 'templates'] as const) for (const incoming of parsed.library[key]) {
      const old = lib[key].find((e) => e.id === incoming.id);
      if (old && JSON.stringify(old) === JSON.stringify(incoming)) continue;
      const entry = { ...incoming, id: old ? freshId(key === 'moves' ? 'move' : 'template') : incoming.id };
      (lib[key] as (typeof entry)[]).push(entry);
    }
    return lib;
  });
}
export function copyReuseEntry(from: ReuseLibraryScope, kind: ReuseEntryKind, id: string, to: ReuseLibraryScope): ReuseActionResult {
  const key = kind === 'move' ? 'moves' : 'templates', entry = getReuseLibrary(from)[key].find((e) => e.id === id);
  if (!entry) return refused('The entry no longer exists.');
  const library = { ...emptyReuseLibrary(), [key]: [entry] };
  return importReuseLibrary(JSON.stringify(library), to);
}
