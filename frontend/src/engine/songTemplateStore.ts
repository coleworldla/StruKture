/** Template services for both LIBRARY and MCP. Prepared plans are detached and checked again at apply. */
import { allSongData, E, songDataFor } from './state';
import { useApp } from '@/store/app';
import { useProject } from './projectStore';
import { newParamId } from './parameterGroups';
import { kfGestureHeld } from './kfView';
import { restoreMappings, routeSources, useRouting } from './routing';
import { refreshChecks, songContext, useLightAct } from './lightactStore';
import { findTimeline } from './lightactExport';
import { secondsToBeat } from './tempoMap';
import { reuseCostForSongs, reuseCostSignature } from './reuseCostContext';
import type { ReuseExportCost } from './reuseCost';
import { captureTemplate, planTemplate, type TemplatePlan, type TemplateTarget } from './songTemplate';
import { applyReuseTransaction, onReuseChanged } from './reuseTransactions';
import { retainApplications, reuseCopy } from './reuseValidation';
import { getReuseLibrary, loadDeviceReuseLibrary, setDeviceReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';
import type { JsonValue, ReuseApplication, ReuseLibraryScope, SongTemplate } from './reuseTypes';
import { lockedLanesChanged } from './kfGroups';

export interface TemplatePreparedPlan extends TemplatePlan {
  id: string; templateId: string; templateName: string; songIds: string[]; options: { includeKeys: boolean; overwrite: boolean };
  cost: ReuseExportCost; beforeFingerprint: string; template: SongTemplate;
}
export interface TemplateApplyResult { changed: boolean; error?: string; skipped: string[]; warnings: string[]; cost: ReuseExportCost }
const seals = new WeakMap<TemplatePreparedPlan, string>();
let watching = false;

/** Derived LightAct sessions must follow the stored presets on apply AND undo/redo. */
function watchPresets(): void {
  if (watching) return; watching = true;
  onReuseChanged((scope) => {
    const ids = new Set(scope.songs.filter((s) => s.presets).map((s) => s.songId)); if (!ids.size) return;
    const state = useLightAct.getState(); const sessions = { ...state.sessions };
    const update = <T extends { preset: ReturnType<typeof useLightAct.getState>['preset'] }>(id: string, session: T) => {
      if (!session.preset) return session;
      const saved = allSongData().get(id)?.lightactPresets?.find((p) => p.id === session.preset!.id);
      if (!saved) return { ...session, preset: null, parked: [], check: null };
      const timeline = state.catalog ? findTimeline(state.catalog, saved.destination) : null;
      const layerIds = timeline ? new Set(timeline.layers.map((l) => l.layer.id)) : null;
      const here = (r: typeof saved.rows[number]) => !layerIds || layerIds.has(r.layerId ?? saved.destination.layerId);
      return { ...session, preset: { ...reuseCopy(saved), rows: reuseCopy(saved.rows.filter(here)) }, parked: reuseCopy(saved.rows.filter((r) => !here(r))) };
    };
    for (const id of ids) if (sessions[id]) sessions[id] = update(id, sessions[id]);
    const current = state.songId && ids.has(state.songId) ? update(state.songId, state) : null;
    useLightAct.setState({ sessions, ...(current ? { preset: current.preset, parked: current.parked, check: current.check } : {}), rev: state.rev + 1 });
    refreshChecks();
  });
}

function context(id: string, templateId?: string): TemplateTarget {
  const c = songContext(id); const d = allSongData().get(id); if (!c || !d) throw new Error(`Song is no longer available: ${id}`);
  const lightact = useLightAct.getState(); const session = lightact.songId === id ? lightact : lightact.sessions[id];
  const presets = d.lightactPresets ?? [];
  const preset = presets.find((p) => p.id === session?.preset?.id) ?? [...presets].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).pop() ?? session?.preset ?? null;
  const sources = routeSources().filter((s) => !s.v.startsWith('kf:') && !s.v.startsWith('lyric:'));
  if (d.lyrics?.lines.length) sources.push({ v: 'lyric:word', name: 'LYRIC·WORD', color: '#e8a94e', group: 'lyrics' });
  return { songId: id, name: c.song.name, tracks: c.tracks, groups: c.groups, profiles: d.notchProfiles ?? [], presets,
    pendingBindings: d.reuse?.pendingBindings ?? [], mappings: useRouting.getState().mappings, endBeat: c.timing ? secondsToBeat(c.timing, c.duration) : null,
    sourceKeys: sources.map((s) => s.v), sourceNames: Object.fromEntries(sources.map((s) => [s.v, s.name])),
    priorTrackMap: templateId ? [...(d.reuse?.applications ?? [])].reverse().find((a) => a.source.kind === 'template' && a.source.id === templateId)?.trackMap : undefined,
    catalog: lightact.catalog, reports: session?.reports ?? {}, preset,
  };
}

function fingerprint(ids: readonly string[]): string {
  return JSON.stringify({ project: useProject.getState().path, songs: ids.map((id) => {
    const c = context(id); const d = songDataFor(id); const song = useApp.getState().songs.find((s) => s.id === id);
    return { id, name: song?.name, duration: song?.dur, tracks: c.tracks, groups: c.groups, profiles: c.profiles, presets: c.presets, reuse: d.reuse, timing: songContext(id)?.timing, sourceKeys: c.sourceKeys, sourceNames: c.sourceNames };
  }), routes: useRouting.getState().mappings, export: reuseCostSignature() });
}

export function captureSongTemplate(songId: string, options: { name: string; includeKeys?: boolean; id?: string; now?: number }): SongTemplate {
  if (!options.name.trim()) throw new Error('Give the template a name');
  return captureTemplate(context(songId), { ...options, id: options.id ?? newParamId('template'), now: options.now ?? Date.now() });
}

export function saveSongTemplate(songId: string, options: { name: string; includeKeys?: boolean; scope?: ReuseLibraryScope }): { changed: boolean; error?: string; template?: SongTemplate } {
  try {
    const scope = options.scope ?? 'project';
    if (scope === 'device') { const loaded = loadDeviceReuseLibrary(); if (!loaded.ok) throw new Error(loaded.error); }
    const template = captureSongTemplate(songId, options);
    const library = reuseCopy(getReuseLibrary(scope)); library.templates.push(template);
    const result = applyReuseTransaction({ label: `save template › ${template.name}`, scope: { songs: [], libraries: [scope] }, apply: () => {
      const written = scope === 'project' ? setProjectReuseLibrary(library) : setDeviceReuseLibrary(library); if (!written.ok) throw new Error(written.error);
    }, log: `template saved › ${template.name} · ${scope} library` });
    return { ...result, ...(result.changed ? { template } : {}) };
  } catch (e) { return { changed: false, error: (e as Error).message }; }
}

export function prepareTemplate(template: SongTemplate, songIds: readonly string[], options: { includeKeys?: boolean; overwrite?: boolean } = {}): TemplatePreparedPlan {
  if (kfGestureHeld()) throw new Error('Finish the keyframe gesture before preparing a template');
  if (!songIds.length) throw new Error('Choose at least one destination song');
  if (songIds.length > 512) throw new Error('A template plan supports at most 512 songs');
  watchPresets();
  const ids = [...songIds], opts = { includeKeys: !!options.includeKeys, overwrite: !!options.overwrite };
  const beforeFingerprint = fingerprint(ids);
  const planned = planTemplate(template, ids.map((id) => context(id, template.id)), { ...opts, newId: newParamId });
  const cost = reuseCostForSongs(planned.songs.map((s) => ({ songId: s.songId, tracks: s.tracks, groups: s.groups, presets: s.presets })));
  const plan: TemplatePreparedPlan = { ...planned, id: newParamId('templatePlan'), templateId: template.id, templateName: template.name, template: reuseCopy(template), songIds: ids, options: opts, cost, beforeFingerprint };
  // A recipe too large for a song is a PREPARE error, never a partial applied show.
  for (const song of plan.songs.filter((s) => s.changed)) retainApplications([makeApplication(plan, song.songId)]);
  seals.set(plan, JSON.stringify(plan));
  return plan;
}

function makeApplication(plan: TemplatePreparedPlan, songId: string): ReuseApplication {
  return { id: newParamId('application'), createdAt: Date.now(), source: { kind: 'template', id: plan.templateId, version: plan.template.version, name: plan.templateName },
    trackMap: reuseCopy(plan.songs.find((s) => s.songId === songId)!.trackMap),
    recipe: { version: 1, kind: 'template', payload: reuseCopy(plan.template) as unknown as JsonValue, options: reuseCopy(plan.options) as unknown as JsonValue },
  };
}

export function applyTemplatePlan(plan: TemplatePreparedPlan, options: { allowOverLimit?: boolean } = {}): TemplateApplyResult {
  const result = (error?: string): TemplateApplyResult => ({ changed: false, ...(error ? { error } : {}), skipped: plan.skipped, warnings: plan.warnings, cost: plan.cost });
  try {
    if (kfGestureHeld()) return result('Finish the keyframe gesture before applying a template');
    if (!seals.has(plan) || seals.get(plan) !== JSON.stringify(plan)) return result('Template preview changed — prepare it again');
    if (fingerprint(plan.songIds) !== plan.beforeFingerprint) return result('Template preview is stale — prepare it again');
    if (plan.cost.overLimit && !options.allowOverLimit) return result('Acknowledge the estimated export cost before applying');
    const changed = plan.songs.filter((s) => s.changed); if (!changed.length) return result();
    // a template that would change a LOCKED KEYFRAMES group's lane in a song is refused [0.49.0]
    for (const s of changed) {
      const locked = lockedLanesChanged(s.songId, s.tracks);
      if (locked.length) return result(`${useApp.getState().songs.find((x) => x.id === s.songId)?.name ?? s.songId}: ${locked.join(', ')} ${locked.length === 1 ? 'sits' : 'sit'} in a LOCKED KEYFRAMES group — unlock it first`);
    }
    const warnings = [...plan.warnings];
    const reuse = new Map(changed.map((s) => {
      const data = songDataFor(s.songId).reuse ?? { snapshots: [], applications: [] };
      const kept = retainApplications([...data.applications, makeApplication(plan, s.songId)]);
      if (kept.dropped.length) warnings.push(`${s.songId}: oldest recipes dropped — ${kept.dropped.join(', ')}`);
      return [s.songId, { snapshots: reuseCopy(data.snapshots), applications: kept.applications, ...(s.pendingBindings.length ? { pendingBindings: reuseCopy(s.pendingBindings) } : {}) }] as const;
    }));
    const applied = applyReuseTransaction({ label: `template › ${plan.templateName}`, scope: { songs: changed.map((s) => ({ songId: s.songId, layout: true, groups: true, profiles: true, presets: true, reuse: true })), routeSongIds: changed.map((s) => s.songId) }, apply: () => {
      restoreMappings(reuseCopy(plan.routes));
      for (const s of changed) {
        const d = songDataFor(s.songId); d.kfTracks = reuseCopy(s.tracks); d.paramGroups = reuseCopy(s.groups); d.notchProfiles = reuseCopy(s.profiles); d.lightactPresets = reuseCopy(s.presets); d.reuse = reuse.get(s.songId)!;
        if (s.songId === E.songId) { E.kfTracks = d.kfTracks; E.paramGroups = d.paramGroups; }
      }
    }, log: `template › ${plan.templateName} · ${changed.length} song${changed.length === 1 ? '' : 's'} · ${plan.cost.label}${plan.skipped.length ? ` · skipped: ${plan.skipped.join('; ')}` : ''}${warnings.length ? ` · ${warnings.join('; ')}` : ''}` });
    return { ...applied, skipped: plan.skipped, warnings, cost: plan.cost };
  } catch (e) { return result((e as Error).message); }
}
