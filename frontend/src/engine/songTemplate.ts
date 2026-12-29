/** Pure template capture/planning. Destination state is explicit; planning never activates a song. */
import type { KfTrack, ParameterGroup } from './state';
import type { NotchProfile } from './notchProfiles';
import type { LaBindingReport, LaBindingRow, LaCatalog, LightActExportPreset } from './lightactTypes';
import { autoAddressForContext, type Mapping } from './routing';
import { exportLanes, findTimeline, healRows, samePath } from './lightactExport';
import { reuseCopy, validateReuseLibrary } from './reuseValidation';
import { REUSE_ENTRY_KEY_CAP, type PendingTemplateBinding, type SongTemplate, type TemplateBinding } from './reuseTypes';

export interface TemplateTarget {
  songId: string; name: string; tracks: readonly KfTrack[]; groups: readonly ParameterGroup[]; profiles: readonly NotchProfile[];
  presets: readonly LightActExportPreset[]; pendingBindings: readonly PendingTemplateBinding[]; mappings: readonly Mapping[];
  endBeat: number | null; sourceKeys: readonly string[]; sourceNames?: Record<string, string>; priorTrackMap?: Record<string, string>; catalog?: LaCatalog | null; reports?: Record<number, LaBindingReport | null>; preset?: LightActExportPreset | null;
}
export interface TemplateSongPlan {
  songId: string; tracks: KfTrack[]; groups: ParameterGroup[]; profiles: NotchProfile[]; presets: LightActExportPreset[];
  pendingBindings: PendingTemplateBinding[]; trackMap: Record<string, string>; changed: boolean;
}
export interface TemplatePlan { songs: TemplateSongPlan[]; routes: Mapping[]; skipped: string[]; warnings: string[]; writtenKeys: number }
const named = (s: string): string => s.trim().toLowerCase();
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => same(x, b[i]));
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>;
  const ka = Object.keys(x).filter((k) => x[k] !== undefined).sort(), kb = Object.keys(y).filter((k) => y[k] !== undefined).sort();
  return ka.length === kb.length && ka.every((k, i) => k === kb[i] && same(x[k], y[k]));
}
const newest = (presets: readonly LightActExportPreset[]) => [...presets].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt)).pop();
const routeSignature = (r: Mapping) => JSON.stringify([r.songId, r.curve, r.src, r.color, r.target, r.addr, r.kind, r.on, r.addrAuto, r.argType ?? 'f', r.ints ?? null, r.response, r.gate ?? null]);

export function captureTemplate(source: TemplateTarget, o: { id: string; name: string; includeKeys?: boolean; now: number }): SongTemplate {
  const ids = new Set(source.tracks.map((t) => t.id));
  const preset = source.preset ?? newest(source.presets);
  const layers = preset && source.catalog && samePath(source.catalog.project_path ?? '', preset.projectPath) ? findTimeline(source.catalog, preset.destination)?.layers ?? [] : [];
  const bindings: TemplateBinding[] = (preset?.rows ?? []).filter((r) => ids.has(r.sourceTrackId)).map((r) => {
    const component = source.groups.flatMap((g) => g.components).find((c) => c.scalarTrackId === r.sourceTrackId);
    return { id: r.id, sourceLaneId: r.sourceTrackId, controlName: r.variableName,
      ...(r.variableGroup ? { controlGroup: r.variableGroup } : {}),
      ...(component?.notchBinding ? { notchBinding: reuseCopy(component.notchBinding) } : {}),
      ...(layers.find((l) => l.layer.id === (r.layerId ?? preset?.destination.layerId)) ? { layerName: layers.find((l) => l.layer.id === (r.layerId ?? preset?.destination.layerId))!.layer.name } : {}),
      ...(r.choices ? { choices: r.choices.map(({ name, kind }) => ({ name, ...(kind !== undefined ? { kind } : {}) })) } : {}),
      ...(r.excluded ? { excluded: true } : {}), ...(r.asVariable ? { asVariable: true } : {}),
    };
  });
  const out: SongTemplate = {
    id: o.id, version: 1, name: o.name.trim(), createdAt: o.now, updatedAt: o.now, includesKeys: !!o.includeKeys,
    tracks: source.tracks.map((t) => ({ ...reuseCopy(t), keys: o.includeKeys ? reuseCopy(t.keys) : [] })), groups: reuseCopy([...source.groups]), profiles: reuseCopy([...source.profiles]), bindings,
    routes: source.mappings.filter((m) => m.songId === source.songId && (!m.curve.startsWith('kf:') || ids.has(m.curve.slice(3)))).map((m) => {
      const { id, songId: _song, curve, ...route } = m;
      return { id, sourceKey: curve, sourceName: m.src, ...(curve.startsWith('kf:') ? { sourceLaneId: curve.slice(3) } : {}), route: reuseCopy(route) };
    }),
  };
  const valid = validateReuseLibrary({ schema: 1, moves: [], templates: [out] }); if (!valid.ok) throw new Error(valid.error);
  return valid.data.templates[0];
}

export function planTemplate(template: SongTemplate, targets: readonly TemplateTarget[], o: { includeKeys: boolean; overwrite: boolean; newId(prefix: string): string }): TemplatePlan {
  const valid = validateReuseLibrary({ schema: 1, moves: [], templates: [template] }); if (!valid.ok) throw new Error(valid.error);
  if (o.includeKeys && !template.includesKeys) throw new Error('This template was saved without keys');
  if (new Set(targets.map((t) => t.songId)).size !== targets.length) throw new Error('A destination song is listed more than once');
  const routes = reuseCopy([...new Map(targets.flatMap((t) => t.mappings).map((r) => [r.id, r])).values()]);
  const skipped: string[] = [], warnings: string[] = [], songs: TemplateSongPlan[] = []; let writtenKeys = 0;
  for (const target of targets) {
    const tracks = reuseCopy([...target.tracks]), groups = reuseCopy([...target.groups]);
    const beforeRoutes = routes.filter((r) => r.songId === target.songId).map(routeSignature);
    const trackMap: Record<string, string> = Object.create(null) as Record<string, string>;
    const accepted = new Set<string>(); const used = new Set<string>();
    const byName = (name: string) => named(name) ? tracks.filter((t) => named(t.name) === named(name)) : [];
    const units: { group?: ParameterGroup; lanes: KfTrack[] }[] = template.groups.map((g) => ({ group: g, lanes: g.components.map((c) => template.tracks.find((t) => t.id === c.scalarTrackId)!) }));
    const grouped = new Set(units.flatMap((u) => u.lanes.map((t) => t.id)));
    for (const tr of template.tracks) if (!grouped.has(tr.id)) units.push({ lanes: [tr] });
    for (const unit of units) {
      const sourceGroup = unit.group;
      const label = unit.group?.label || unit.lanes[0].name || '(unnamed)';
      let reason = '';
      const matches = unit.lanes.map((src, index) => {
        const hits = byName(src.name); if (hits.length > 1) { reason = 'ambiguous lane name'; return undefined; }
        if (hits.length === 1) return hits[0];
        const prior = tracks.find((t) => t.id === target.priorTrackMap?.[src.id]); if (prior) return prior;
        if (!unit.group) return undefined;
        const gs = groups.filter((g) => named(g.label) === named(sourceGroup!.label) && g.kind === sourceGroup!.kind);
        if (gs.length > 1) { reason = 'ambiguous parameter name'; return undefined; }
        if (gs.length === 1) return tracks.find((t) => t.id === gs[0].components[index]?.scalarTrackId);
        return undefined;
      });
      if (matches.some((m) => m && used.has(m.id)) || new Set(matches.filter(Boolean).map((m) => m!.id)).size !== matches.filter(Boolean).length) reason = 'destination lane matched more than once';
      if (!o.overwrite && matches.some((m) => m?.keys.length)) reason = 'has keys — whole parameter preserved';
      const owners = new Set(matches.flatMap((m) => m ? groups.filter((g) => g.components.some((c) => c.scalarTrackId === m.id)).map((g) => g.id) : []));
      if (owners.size) {
        const all = new Set(matches.filter(Boolean).map((m) => m!.id));
        if (!sourceGroup || owners.size !== 1 || groups.some((g) => owners.has(g.id) && (g.kind !== sourceGroup.kind || g.components.some((c) => !all.has(c.scalarTrackId))))) reason = 'belongs to a different parameter';
      }
      if (reason) { skipped.push(`${target.name} › ${label}: ${reason}`); continue; }
      for (const [index, src] of unit.lanes.entries()) {
        const existing = matches[index]; const id = existing?.id ?? o.newId('kt');
        trackMap[src.id] = id; accepted.add(src.id); used.add(id);
        const keys = o.includeKeys ? reuseCopy(src.keys) : existing?.keys ?? [];
        if (o.includeKeys && !same(existing?.keys ?? [], keys)) { writtenKeys += keys.length; if (writtenKeys > REUSE_ENTRY_KEY_CAP) throw new Error('Template application exceeds 200,000 written keys'); }
        if (target.endBeat !== null && keys.some((k) => k[0] > target.endBeat!)) warnings.push(`${target.name} › ${src.name}: keys past the song end are kept`);
        const next = { ...reuseCopy(src), id, keys, ...(existing?.h !== undefined ? { h: existing.h } : {}) };
        // its KEYFRAMES group is the target song's own [0.49.0]: a lane there stays in its group, a new one starts at the top level
        delete next.group;
        if (existing?.group) next.group = existing.group;
        const at = tracks.findIndex((t) => t.id === id); if (at < 0) tracks.push(next); else tracks[at] = next;
      }
      if (unit.group) {
        const old = groups.find((g) => owners.has(g.id));
        const next = { ...reuseCopy(unit.group), id: old?.id ?? o.newId('pg'), ...(old?.collapsed !== undefined ? { collapsed: old.collapsed } : {}), components: unit.group.components.map((c, i) => ({ ...reuseCopy(c), id: old?.components[i]?.id ?? o.newId('pc'), scalarTrackId: trackMap[c.scalarTrackId] })) };
        if (old) groups[groups.indexOf(old)] = next; else groups.push(next);
      }
    }
    for (const r of template.routes) {
      if (r.sourceLaneId && !accepted.has(r.sourceLaneId)) { skipped.push(`${target.name} › ${r.sourceName}: route lane was skipped`); continue; }
      let sourceKey = r.sourceKey;
      if (!r.sourceLaneId && /^(sn:|an:)/.test(sourceKey)) {
        const hits = Object.entries(target.sourceNames ?? {}).filter(([key, name]) => key.split(':')[0] === sourceKey.split(':')[0] && named(name) === named(r.sourceName));
        if (hits.length !== 1) { skipped.push(`${target.name} › ${r.sourceName}: route source name is missing or ambiguous`); continue; }
        sourceKey = hits[0][0];
      }
      if (!r.sourceLaneId && !target.sourceKeys.includes(sourceKey)) { skipped.push(`${target.name} › ${r.sourceName}: route source is unavailable`); continue; }
      const curve = r.sourceLaneId ? `kf:${trackMap[r.sourceLaneId]}` : sourceKey;
      const src = r.sourceLaneId ? `KEY·${tracks.find((t) => t.id === trackMap[r.sourceLaneId!])!.name}` : r.route.src;
      const candidate: Mapping = { ...reuseCopy(r.route), id: o.newId('route'), curve, src, songId: target.songId };
      if (candidate.addrAuto && routes.some((m) => m.addrAuto && routeSignature(m) === routeSignature({ ...candidate, addr: m.addr }))) continue;
      if (candidate.addrAuto) candidate.addr = autoAddressForContext(candidate, { songName: target.name, tracks, ...(curve.startsWith('ext:') ? { sourceSlug: r.route.addr.split('/').pop() } : {}) }, routes);
      if (!routes.some((m) => routeSignature(m) === routeSignature(candidate))) routes.push(candidate);
    }
    const presets = reuseCopy([...target.presets]); const preset = target.preset ?? newest(presets);
    const catalog = target.catalog && preset && samePath(target.catalog.project_path ?? '', preset.projectPath) ? target.catalog : null;
    const timeline = catalog && preset ? findTimeline(catalog, preset.destination) : null;
    let rows = reuseCopy(preset?.rows ?? []); const initialRows = [...rows];
    const replacedBindingLanes = new Set<string>();
    const pendingBindings = reuseCopy([...target.pendingBindings]);
    const addPending = (binding: TemplateBinding, trackId: string, reason: string) => {
      warnings.push(`${target.name} › ${binding.controlName}: pending — ${reason}`);
      const old = pendingBindings.find((p) => p.templateId === template.id && p.trackId === trackId && p.binding.id === binding.id);
      const p = { id: old?.id ?? o.newId('pending'), templateId: template.id, trackId, binding: reuseCopy(binding), reason };
      if (old) pendingBindings[pendingBindings.indexOf(old)] = p; else pendingBindings.push(p);
    };
    for (const binding of template.bindings) {
      const trackId = trackMap[binding.sourceLaneId]; if (!trackId) continue;
      if (!o.overwrite && initialRows.some((r) => r.sourceTrackId === trackId)) { skipped.push(`${target.name} › ${binding.controlName}: destination binding preserved`); continue; }
      if (!timeline || !preset) { addPending(binding, trackId, 'read and choose the destination in LIGHTACT BRIDGE'); continue; }
      const candidates: LaBindingRow[] = [];
      for (const tl of timeline.layers.filter((l) => !binding.layerName || l.layer.name === binding.layerName)) {
        const placeholder: LaBindingRow = { id: o.newId('lb'), sourceTrackId: trackId, variableId: -1, curveId: -1, variableName: binding.controlName, variableGroup: binding.controlGroup, layerId: tl.layer.id, ...(binding.choices ? { choices: binding.choices.map((c, i) => ({ ...c, id: -i - 1 })) } : {}) };
        let report = target.reports?.[tl.layer.id] ?? null;
        if (report && binding.notchBinding) {
          const want = binding.notchBinding;
          const nodes = new Set(report.notch_nodes.filter((n) => n.block_sha256 === want.blockSha256 && n.composition_guid === want.compositionGuid).map((n) => n.node_id));
          report = { ...report, variables: report.variables.map((v) => ({ ...v, targets: v.targets.filter((t) => nodes.has(t.node_id) && t.attribute_id === want.propertyUniqueId) })) };
        }
        const healed = healRows(exportLanes(tracks, groups), tl.layer, report, [placeholder]).rows[0];
        if (!healed) continue;
        if (binding.choices) {
          const available = tl.layer.variables.find((v) => v.id === healed.variableId)?.reference?.options ?? [];
          const choices = binding.choices.map((c) => available.filter((v) => v.name === c.name && (c.kind === undefined || c.kind === v.kind)));
          if (choices.some((cs) => cs.length !== 1)) continue;
          healed.choices = choices.map((cs) => reuseCopy(cs[0]));
        }
        if (binding.excluded) healed.excluded = true; if (binding.asVariable) healed.asVariable = true;
        candidates.push(healed);
      }
      if (candidates.length !== 1) { addPending(binding, trackId, candidates.length ? 'control name is ambiguous across destination layers' : 'no unique compatible control was found'); continue; }
      const candidate = candidates[0];
      const occupied = rows.find((r) => r.variableId === candidate.variableId && (r.layerId ?? preset.destination.layerId) === candidate.layerId);
      if (occupied && occupied.sourceTrackId !== trackId) { addPending(binding, trackId, 'control is already bound to another lane'); continue; }
      const prior = initialRows.find((r) => r.sourceTrackId === trackId && r.variableId === candidate.variableId && (r.layerId ?? preset.destination.layerId) === candidate.layerId);
      if (o.overwrite && !replacedBindingLanes.has(trackId)) { rows = rows.filter((r) => r.sourceTrackId !== trackId); replacedBindingLanes.add(trackId); }
      const current = rows.find((r) => r.sourceTrackId === trackId && r.variableId === candidate.variableId && (r.layerId ?? preset.destination.layerId) === candidate.layerId);
      if (prior) candidate.id = prior.id;
      if (current) { candidate.id = current.id; rows[rows.indexOf(current)] = candidate; } else rows.push(candidate);
      for (let i = pendingBindings.length - 1; i >= 0; i--) if (pendingBindings[i].templateId === template.id && pendingBindings[i].trackId === trackId && pendingBindings[i].binding.id === binding.id) pendingBindings.splice(i, 1);
    }
    if (preset && !same(rows, preset.rows)) {
      const updated = { ...reuseCopy(preset), rows }; const index = presets.findIndex((p) => p.id === preset.id); if (index >= 0) presets[index] = updated; else presets.push(updated);
    }
    const profiles = reuseCopy([...target.profiles]);
    if (accepted.size) for (const p of template.profiles) if (!profiles.some((x) => x.source.sha256 === p.source.sha256)) profiles.push(reuseCopy(p));
    const changed = !same(tracks, target.tracks) || !same(groups, target.groups) || !same(profiles, target.profiles) || !same(presets, target.presets) || !same(pendingBindings, target.pendingBindings) || !same(beforeRoutes, routes.filter((r) => r.songId === target.songId).map(routeSignature));
    songs.push({ songId: target.songId, tracks, groups, profiles, presets, pendingBindings, trackMap, changed });
  }
  return { songs, routes, skipped, warnings, writtenKeys };
}
