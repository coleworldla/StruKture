/** Reuse tool definitions are lazy: importing the MCP registry never reads an engine store. */
import type { McpTool } from './mcp';
import { applyMcpPlan, holdMcpPlan } from './reuseMcpPlans';
import type { MoveCaptureSource, MovePlacement } from './movesLibrary';
import type { LaneSnapshot, ReuseLibraryScope, SavedMove } from './reuseTypes';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const previewFields = { planId: str('omit to preview; pass the returned token to apply that exact preview'), allowOverLimit: { type: 'boolean', description: 'explicitly acknowledge an estimated export limit before materializing; the actual exporter still enforces its limits' } };
function fields(a: Record<string, unknown>, keys: readonly string[]) {
  for (const key of Object.keys(a)) if (!keys.includes(key)) throw new Error(`unknown argument: ${key}`);
  if (a.allowOverLimit !== undefined && typeof a.allowOverLimit !== 'boolean') throw new Error('allowOverLimit must be boolean');
  if (a.planId !== undefined) {
    if (Object.keys(a).some(k => k !== 'planId' && k !== 'allowOverLimit')) throw new Error('apply accepts only planId and allowOverLimit; prepare again to change settings');
  }
}

async function songId(value: unknown): Promise<string> {
  const { E } = await import('./state');
  const { useApp } = await import('@/store/app');
  const id = value ?? E.songId;
  if (typeof id !== 'string' || !useApp.getState().songs.some(s => s.id === id)) throw new Error('songId must name an existing song; omit for the active song');
  return id;
}
function textId(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256) throw new Error(`${label} must be a nonempty string`);
  return value;
}
async function library(value: unknown, allowBuiltIn = false) {
  if (value === 'builtin' && allowBuiltIn) {
    const { movePresets } = await import('./movePresets');
    return { scope: 'builtin' as const, value: { schema: 1 as const, moves: movePresets().map(p => p.move), templates: [] } };
  }
  const scope: ReuseLibraryScope = value === undefined ? 'project' : value === 'project' || value === 'device' ? value : (() => { throw new Error('libraryScope must be project or device'); })();
  const store = await import('./reuseLibraryStore');
  if (scope === 'device') { const r = store.loadDeviceReuseLibrary(); if (!r.ok) throw new Error(r.error); }
  return { scope, value: store.getReuseLibrary(scope) };
}
function placement(value: unknown): MovePlacement {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('placement must be an object');
  const p = value as Record<string, unknown>;
  if (p.targetTrackId !== undefined) textId(p.targetTrackId, 'targetTrackId');
  if (p.trackMap !== undefined && (!p.trackMap || typeof p.trackMap !== 'object' || Array.isArray(p.trackMap) || Object.entries(p.trackMap).some(([k, v]) => !k || typeof v !== 'string' || !v.trim()))) throw new Error('trackMap must map source lane ids to destination lane ids');
  const target = { ...(p.targetTrackId === undefined ? {} : { targetTrackId: p.targetTrackId as string }), ...(p.trackMap === undefined ? {} : { trackMap: p.trackMap as Record<string, string> }) };
  if (p.kind === 'playhead') {
    fields(p, ['kind', 'beat', 'targetTrackId', 'trackMap']);
    if (typeof p.beat !== 'number' || !Number.isFinite(p.beat) || p.beat < 0) throw new Error('playhead placement needs a finite nonnegative beat');
    return { kind: 'playhead', beat: p.beat, ...target };
  }
  if (p.kind !== 'section' && p.kind !== 'family') throw new Error('placement kind must be playhead, section, or family');
  fields(p, ['kind', p.kind === 'section' ? 'sectionIndex' : 'family', 'fit', 'align', 'targetTrackId', 'trackMap']);
  if (p.fit !== 'once' && p.fit !== 'repeat') throw new Error('fit must be once or repeat');
  if (p.align !== undefined && p.align !== 'same' && p.align !== 'end') throw new Error('align must be same or end');
  const opts = { fit: p.fit as 'once' | 'repeat', align: (p.align ?? 'same') as 'same' | 'end', ...target };
  if (p.kind === 'family') return { kind: 'family', family: textId(p.family, 'family'), ...opts };
  if (typeof p.sectionIndex !== 'number' || !Number.isSafeInteger(p.sectionIndex) || p.sectionIndex < 0) throw new Error('sectionIndex must be a zero-based section index');
  return { kind: 'section', sectionIndex: p.sectionIndex, ...opts };
}
function snapshotScope(a: Record<string, unknown>): LaneSnapshot['scope'] {
  const kind = a.scope ?? 'song';
  if (kind === 'song') {
    if (a.trackId !== undefined || a.groupId !== undefined) throw new Error('song scope takes no trackId or groupId');
    return { kind };
  }
  if (kind === 'lane' && a.groupId === undefined) return { kind, trackId: textId(a.trackId, 'trackId') };
  if (kind === 'parameter' && a.trackId === undefined) return { kind, groupId: textId(a.groupId, 'groupId') };
  throw new Error('scope must be song, lane with trackId, or parameter with groupId');
}
function applied<T extends { error?: string }>(result: T): T { if (result.error) throw new Error(result.error); return result; }
/** What a move captures, from save_move / update_move arguments (kind range = the default; trackIds default = `lanes`). */
async function moveSource(a: Record<string, unknown>, songId: string, lanes?: string[]): Promise<MoveCaptureSource> {
  const kind = a.kind ?? 'range';
  const only = (keys: string[]) => { for (const k of ['from', 'to', 'trackIds', 'keys', 'groupId']) if (a[k] !== undefined && !keys.includes(k)) throw new Error(`${k} does not apply to a ${String(kind)} move`); };
  if (kind === 'range') {
    only(['from', 'to', 'trackIds']);
    if (typeof a.from !== 'number' || typeof a.to !== 'number') throw new Error('a range move needs from and to in beats');
    if (a.trackIds !== undefined && (!Array.isArray(a.trackIds) || !a.trackIds.length || a.trackIds.some(t => typeof t !== 'string'))) throw new Error('trackIds must be a nonempty list of lane ids');
    const { songDataFor } = await import('./state');
    const all = songDataFor(songId).kfTracks.map(t => t.id), kept = lanes?.filter(id => all.includes(id));
    return { kind, from: a.from, to: a.to, trackIds: (a.trackIds as string[] | undefined) ?? (kept?.length ? kept : all) };
  }
  if (kind === 'selection') {
    only(['keys']);
    if (!Array.isArray(a.keys) || !a.keys.length || a.keys.some(k => !k || typeof k !== 'object' || typeof (k as { trackId?: unknown }).trackId !== 'string' || !Number.isSafeInteger((k as { index?: unknown }).index))) throw new Error('keys must be a nonempty list of {trackId, index}');
    return { kind, keys: a.keys as { trackId: string; index: number }[] };
  }
  if (kind === 'parameter') {
    only(['groupId']);
    return { kind, groupId: textId(a.groupId, 'groupId') };
  }
  throw new Error('kind must be range, selection or parameter');
}
const moveCaptureFields = { songId: str('song to capture from; default active'), kind: { type: 'string', enum: ['range', 'selection', 'parameter'] }, from: { type: 'number', description: 'range: first beat' }, to: { type: 'number', description: 'range: last beat' }, trackIds: { type: 'array', items: { type: 'string' }, description: 'range: lane ids (get_keyframes); default every lane of the song' }, keys: { type: 'array', items: obj({ trackId: str('lane id'), index: { type: 'number', description: 'key index in get_keyframes order' } }, ['trackId', 'index']), description: 'selection: the keys to save' }, groupId: str('parameter: the parameter group id') };
const movePayload = (move: SavedMove | undefined) => ({ moveId: move?.id ?? null, name: move?.name ?? null, frameBeats: move?.clip.frame.to ?? null, lanes: move?.clip.lanes.map(t => ({ id: t.id, name: t.name, extent: t.extent })) ?? [], updatedAt: move?.updatedAt ?? null });

export const REUSE_TOOLS: McpTool[] = [
  {
    name: 'get_generators', description: 'List all 54 GENERATOR ids, descriptions, and needs. Pass generator for its typed settings and choices. run_generator uses these defaults unless supplied; it does not change the panel settings.',
    inputSchema: obj({ generator: str('optional generator id for detailed settings') }),
    run: async a => {
      fields(a, ['generator']);
      const { generatorDefs } = await import('./kfGen/registry');
      const defs = generatorDefs();
      if (a.generator === undefined) return defs.map(d => ({ id: d.id, name: d.name, category: d.category, description: d.blurb, needs: d.needs ?? [] }));
      if (typeof a.generator !== 'string') throw new Error('generator must be an id');
      const d = defs.find(d => d.id === a.generator);
      if (!d) throw new Error('unknown generator');
      const { genContext } = await import('./generator');
      const ctx = genContext();
      return { id: d.id, name: d.name, params: d.params.map(p => ({ ...p, ...('options' in p && typeof p.options === 'function' ? { options: p.options(ctx) } : {}), show: undefined, fmt: undefined })) };
    },
  },
  {
    name: 'run_generator', description: 'Preview a GENERATOR on an active-song lane using SECTION, LOOP, KEYFRAMES RANGE, or explicit from/to beats. Returns export cost, what it would write — keys (the generated [beat, value, mode?] keys, up to 2,000; null above that) and curve (the lane before and after, sampled at previewPoints even beats over the range, default 128) — and a five-minute planId, without writing. Call again with only planId and optional allowOverLimit to write ordinary keys plus its recipe in one undo step. Changes since preview require a new preview.',
    inputSchema: obj({ ...previewFields, generator: str('id from get_generators'), track: str('KEYFRAMES lane id or exact unambiguous name; default selected lane'), params: { type: 'object' }, rangeMode: { type: 'string', enum: ['section', 'loop', 'range'] }, from: { type: 'number' }, to: { type: 'number' }, blend: { type: 'string', enum: ['replace', 'add', 'multiply'] }, previewPoints: { type: 'number', description: 'preview: how many points the returned curve has, 2-1024 (default 128)' } }),
    run: async a => {
      fields(a, ['planId', 'allowOverLimit', 'generator', 'track', 'params', 'rangeMode', 'from', 'to', 'blend', 'previewPoints']);
      if (a.planId !== undefined) return applyMcpPlan('generator', a.planId, a.allowOverLimit === true);
      const { prepareMcpGenerator } = await import('./mcpGenerator');
      const plan = prepareMcpGenerator(a);
      return { ...holdMcpPlan('generator', plan.data, plan.summary, plan.apply), ...plan.preview };
    },
  },
  {
    name: 'get_moves', description: 'List MOVE LIBRARY entries: project or device saves, or builtin factory presets with categories and descriptions — among them manimgx’s eases, timing curves and animation presets (Eases, Timing curves, Animations), each with its source: the manimgx function or animation it plays and how closely (within, as a share of the lane; 0 = exactly). category and query filter as MOVE LIBRARY’s CATEGORY and search box do (query matches names, descriptions and manimgx names in any spelling: easeOutBounce, ease_out_bounce). Returns ids, frame lengths and source lane ids without exporting key arrays.',
    inputSchema: obj({ libraryScope: { type: 'string', enum: ['project', 'device', 'builtin'] }, category: str('builtin only: one of MOVE LIBRARY’s preset categories (Fades … Multi-lane looks, Eases, Timing curves, Animations)'), query: str('search, as MOVE LIBRARY’s search box: a saved move by name, a preset by name, description or manimgx name') }),
    run: async a => {
      fields(a, ['libraryScope', 'category', 'query']); const lib = await library(a.libraryScope, true);
      const { getMovePreset, movePresetAccuracy, movePresetMatches, MOVE_PRESET_CATEGORIES } = await import('./movePresets');
      const cat = a.category, q = a.query;
      if (q !== undefined && typeof q !== 'string') throw new Error('query must be a string');
      if (cat !== undefined) {
        if (lib.scope !== 'builtin') throw new Error('category filters the builtin presets: pass libraryScope "builtin"');
        if (typeof cat !== 'string' || !MOVE_PRESET_CATEGORIES.some(c => c.toLowerCase() === cat.toLowerCase())) throw new Error(`category must be one of ${MOVE_PRESET_CATEGORIES.join(', ')}`);
      }
      const category = typeof cat === 'string' ? cat : 'ALL', query = typeof q === 'string' ? q : '';
      const moves = lib.value.moves.flatMap(m => {
        const preset = lib.scope === 'builtin' ? getMovePreset(m.id) : undefined;
        if (preset ? !movePresetMatches(preset, category, query) : !m.name.toLowerCase().includes(query.trim().toLowerCase())) return [];
        return [{ id: m.id, name: m.name, ...(preset && { category: preset.category, description: preset.description }),
          ...(preset?.source && { source: { library: preset.source.library, kind: preset.source.kind, name: preset.source.name, within: preset.source.within, accuracy: movePresetAccuracy(preset.source), ...(preset.source.range && { range: preset.source.range }) } }),
          frameBeats: m.clip.frame.to, lanes: m.clip.lanes.map(t => ({ id: t.id, name: t.name, extent: t.extent })), updatedAt: m.updatedAt }];
      });
      return { libraryScope: lib.scope, ...(a.category !== undefined && { category }), ...(query && { query }), moves };
    },
  },
  {
    name: 'save_move', description: 'Save a MOVE to MOVE LIBRARY, as SAVE MOVE does: a beat range of keyframe lanes (kind "range", the default), chosen keys (kind "selection") or one parameter (kind "parameter"). LINKed lanes come along. Writes at once, in one undo step and one LOG line; the move shows in MOVE LIBRARY › MOVES. Returns its id for place_move.',
    inputSchema: obj({ name: str('move name'), libraryScope: { type: 'string', enum: ['project', 'device'] }, ...moveCaptureFields }, ['name']),
    run: async a => {
      fields(a, ['name', 'libraryScope', 'songId', 'kind', 'from', 'to', 'trackIds', 'keys', 'groupId']);
      const id = await songId(a.songId), name = textId(a.name, 'name'), lib = await library(a.libraryScope);
      const source = await moveSource(a, id);
      const actions = await import('./reuseLibraryActions');
      const { move, ...report } = applied(actions.saveMoveToLibrary(id, source, name, lib.scope as ReuseLibraryScope));
      return { ...report, libraryScope: lib.scope, ...movePayload(move), name: move?.name ?? name };
    },
  },
  {
    name: 'update_move', description: 'Change a saved MOVE in place instead of saving "… v2": a new name, and / or its keys captured again from the lanes (the same arguments as save_move; a range with only from / to captures the lanes the move was saved from, those still in the song). The id stays, so place_move calls and recipes keep working. One undo step and one LOG line; MOVE LIBRARY shows the change. Built-in presets cannot be changed.',
    inputSchema: obj({ moveId: str('id from get_moves'), libraryScope: { type: 'string', enum: ['project', 'device'] }, name: str('new name; omitted = keep'), ...moveCaptureFields }, ['moveId']),
    run: async a => {
      fields(a, ['moveId', 'libraryScope', 'name', 'songId', 'kind', 'from', 'to', 'trackIds', 'keys', 'groupId']);
      const moveId = textId(a.moveId, 'moveId'), lib = await library(a.libraryScope);
      const old = lib.value.moves.find(m => m.id === moveId); if (!old) throw new Error(`moveId was not found in the ${lib.scope} library (get_moves lists it)`);
      if (a.name !== undefined) textId(a.name, 'name');
      const recapture = ['kind', 'from', 'to', 'trackIds', 'keys', 'groupId'].some(k => a[k] !== undefined);
      if (!recapture && a.songId !== undefined) throw new Error('songId needs something to capture (kind, from / to, keys or groupId)');
      if (!recapture && a.name === undefined) throw new Error('nothing to change: give a name and / or what to capture again');
      const id = await songId(a.songId);
      const source = recapture ? await moveSource(a, id, old.clip.lanes.map(t => t.id)) : undefined;
      const actions = await import('./reuseLibraryActions');
      const { move, ...report } = applied(actions.updateMoveInLibrary(lib.scope as ReuseLibraryScope, moveId, { ...(a.name !== undefined && { name: a.name as string }), ...(source && { songId: id, source }) }));
      return { ...report, libraryScope: lib.scope, ...movePayload(move ?? old), recaptured: !!source, ...(!report.changed && { unchanged: true }) };
    },
  },
  {
    name: 'delete_move', description: 'Delete a saved MOVE from the project or device library, as MOVE LIBRARY › DELETE does — one undo step and one LOG line. Keys a placed move already wrote stay in their lanes. Built-in presets cannot be deleted.',
    inputSchema: obj({ moveId: str('id from get_moves'), libraryScope: { type: 'string', enum: ['project', 'device'] } }, ['moveId']),
    run: async a => {
      fields(a, ['moveId', 'libraryScope']);
      const moveId = textId(a.moveId, 'moveId'), lib = await library(a.libraryScope);
      const old = lib.value.moves.find(m => m.id === moveId); if (!old) throw new Error(`moveId was not found in the ${lib.scope} library (get_moves lists it)`);
      const actions = await import('./reuseLibraryActions');
      const report = applied(actions.deleteReuseEntry(lib.scope as ReuseLibraryScope, 'move', moveId));
      return { ...report, libraryScope: lib.scope, deleted: { moveId, name: old.name }, remaining: lib.scope === 'project' || lib.scope === 'device' ? (await library(lib.scope)).value.moves.length : null };
    },
  },
  {
    name: 'place_move', description: 'Preview a saved MOVE at a beat, section, or every named section family. Returns matching/skipped lanes and export cost. Apply the returned planId in a second call; writes ordinary keys and a frozen recipe in one undo step.',
    inputSchema: obj({ ...previewFields, moveId: str('id from get_moves'), libraryScope: { type: 'string', enum: ['project', 'device', 'builtin'] }, songId: str('destination song id; default active'), placement: { type: 'object', description: '{kind:"playhead",beat} or {kind:"section",sectionIndex,fit:"once"|"repeat",align?:"same"|"end"} or {kind:"family",family,fit,align?}. All accept targetTrackId for a single-lane move or trackMap mapping source lane ids from get_moves to existing destination lane ids. Section index is zero-based.' } }),
    run: async a => {
      fields(a, ['planId', 'allowOverLimit', 'moveId', 'libraryScope', 'songId', 'placement']);
      if (a.planId !== undefined) return applyMcpPlan('move', a.planId, a.allowOverLimit === true);
      const id = textId(a.moveId, 'moveId'), lib = await library(a.libraryScope, true), dest = await songId(a.songId), where = placement(a.placement);
      const move = lib.value.moves.find(m => m.id === id); if (!move) throw new Error('moveId was not found in that library');
      const actions = await import('./reuseLibraryActions');
      const p = actions.prepareMoveForSong(dest, move, where); if ('refused' in p) throw new Error(p.refused);
      const summary = { songId: dest, moveId: id, cost: p.cost, placements: p.plan.placements.length, lanes: p.plan.writes.map(t => ({ trackId: t.id, keys: t.keys.length })), unplaced: p.plan.unplaced, warnings: p.plan.warnings };
      return holdMcpPlan('move', p, summary, allowOverLimit => ({ ...summary, ...applied(actions.applyPreparedMove(p, { allowOverLimit })) }));
    },
  },
  {
    name: 'get_snapshots', description: 'List a song\'s named lane, parameter, and whole-song snapshots. Snapshot keys remain inside the project and travel in packages.',
    inputSchema: obj({ songId: str('song id; default active') }),
    run: async a => {
      fields(a, ['songId']); const id = await songId(a.songId); const { songDataFor } = await import('./state');
      return { songId: id, snapshots: (songDataFor(id).reuse?.snapshots ?? []).map(s => ({ id: s.id, name: s.name, createdAt: s.createdAt, scope: s.scope, lanes: s.tracks.length, keys: s.tracks.reduce((n, t) => n + t.keys.length, 0) })) };
    },
  },
  {
    name: 'take_snapshot', description: 'Save named keyframe state for one lane, parameter, or every lane in a song, in one undo step. Keeps the newest 20 snapshots and reports any dropped name. Returns export-cost estimate for captured lanes.',
    inputSchema: obj({ songId: str('song id; default active'), name: str('snapshot name'), scope: { type: 'string', enum: ['lane', 'parameter', 'song'] }, trackId: str('lane scope only'), groupId: str('parameter scope only') }, ['name']),
    run: async a => {
      fields(a, ['songId', 'name', 'scope', 'trackId', 'groupId']);
      const id = await songId(a.songId), name = textId(a.name, 'name'), scope = snapshotScope(a);
      const actions = await import('./reuseLibraryActions');
      const result = applied(actions.takeSnapshot(id, scope, name));
      const { snapshot, ...report } = result;
      return { ...report, songId: id, snapshotId: snapshot?.id ?? null, name: snapshot?.name ?? name };
    },
  },
  {
    name: 'restore_snapshot', description: 'Preview restoring a snapshot, including added/removed/changed lanes and export cost. Apply with only planId after reviewing. Restores lane state in one undo step and reports missing grouped lanes.',
    inputSchema: obj({ ...previewFields, songId: str('song id; default active'), snapshotId: str('id from get_snapshots') }),
    run: async a => {
      fields(a, ['planId', 'allowOverLimit', 'songId', 'snapshotId']);
      if (a.planId !== undefined) return applyMcpPlan('snapshot', a.planId, a.allowOverLimit === true);
      const id = await songId(a.songId), snapshotId = textId(a.snapshotId, 'snapshotId');
      const { songDataFor } = await import('./state');
      const s = songDataFor(id).reuse?.snapshots.find(s => s.id === snapshotId); if (!s) throw new Error('snapshotId was not found in this song');
      const actions = await import('./reuseLibraryActions');
      const p = actions.prepareSnapshotForSong(id, s); if ('refused' in p) throw new Error(p.refused);
      const summary = { songId: id, snapshotId, cost: p.cost, added: p.plan.added, removed: p.plan.removed, changed: p.plan.changed, skipped: p.plan.skipped };
      return holdMcpPlan('snapshot', p, summary, allowOverLimit => ({ ...summary, ...applied(actions.applyPreparedSnapshot(p, { allowOverLimit })) }));
    },
  },
  {
    name: 'get_templates', description: 'List saved song TEMPLATES in the project or device library, with layout, route, binding, and optional-key counts.',
    inputSchema: obj({ libraryScope: { type: 'string', enum: ['project', 'device'] } }),
    run: async a => {
      fields(a, ['libraryScope']); const lib = await library(a.libraryScope);
      return { libraryScope: lib.scope, templates: lib.value.templates.map(t => ({ id: t.id, name: t.name, lanes: t.tracks.length, parameters: t.groups.length, routes: t.routes.length, bindings: t.bindings.length, includesKeys: t.includesKeys, updatedAt: t.updatedAt })) };
    },
  },
  {
    name: 'save_template', description: 'Save a song TEMPLATE to MOVE LIBRARY, as SAVE TEMPLATE does: the song\'s lane layout, parameters, its own routes and LightAct bindings, and its keys when includeKeys is true. Writes at once, in one undo step and one LOG line; the template shows in MOVE LIBRARY › TEMPLATES. Returns its id for apply_template.',
    inputSchema: obj({ name: str('template name'), libraryScope: { type: 'string', enum: ['project', 'device'] }, songId: str('song to capture; default active'), includeKeys: { type: 'boolean', description: 'WITH KEYS; default false' } }, ['name']),
    run: async a => {
      fields(a, ['name', 'libraryScope', 'songId', 'includeKeys']);
      if (a.includeKeys !== undefined && typeof a.includeKeys !== 'boolean') throw new Error('includeKeys must be boolean');
      const id = await songId(a.songId), name = textId(a.name, 'name'), lib = await library(a.libraryScope);
      const service = await import('./songTemplateStore');
      const { template, ...report } = applied(service.saveSongTemplate(id, { name, includeKeys: a.includeKeys === true, scope: lib.scope as ReuseLibraryScope }));
      return { ...report, libraryScope: lib.scope, templateId: template?.id ?? null, name: template?.name ?? name, lanes: template?.tracks.length ?? 0, parameters: template?.groups.length ?? 0, routes: template?.routes.length ?? 0, bindings: template?.bindings.length ?? 0, includesKeys: template?.includesKeys ?? false };
    },
  },
  {
    name: 'apply_template', description: 'Preview a song TEMPLATE for selected songIds or allSongs:true. Existing keyed lanes are protected unless overwrite:true; includeKeys is off by default. Reports skipped items, unresolved bindings, and export cost. Apply the returned planId in a second call for one undo step across all affected songs.',
    inputSchema: obj({ ...previewFields, templateId: str('id from get_templates'), libraryScope: { type: 'string', enum: ['project', 'device'] }, songIds: { type: 'array', items: { type: 'string' } }, allSongs: { type: 'boolean' }, includeKeys: { type: 'boolean' }, overwrite: { type: 'boolean' } }),
    run: async a => {
      fields(a, ['planId', 'allowOverLimit', 'templateId', 'libraryScope', 'songIds', 'allSongs', 'includeKeys', 'overwrite']);
      if (a.planId !== undefined) return applyMcpPlan('template', a.planId, a.allowOverLimit === true);
      for (const key of ['allSongs', 'includeKeys', 'overwrite']) if (a[key] !== undefined && typeof a[key] !== 'boolean') throw new Error(`${key} must be boolean`);
      if (a.songIds !== undefined && (!Array.isArray(a.songIds) || !a.songIds.length || a.songIds.some(s => typeof s !== 'string') || new Set(a.songIds).size !== a.songIds.length)) throw new Error('songIds must be a nonempty list of distinct song ids');
      if (a.allSongs === true && a.songIds !== undefined) throw new Error('choose songIds or allSongs');
      const id = textId(a.templateId, 'templateId'), lib = await library(a.libraryScope);
      const template = lib.value.templates.find(t => t.id === id); if (!template) throw new Error('templateId was not found in that library');
      const { useApp } = await import('@/store/app');
      const ids = a.allSongs === true ? useApp.getState().songs.map(s => s.id) : a.songIds as string[] | undefined ?? [await songId(undefined)];
      for (const id of ids) await songId(id);
      if (!ids.length) throw new Error('the set list is empty');
      const service = await import('./songTemplateStore');
      const p = service.prepareTemplate(template, ids, { includeKeys: a.includeKeys === true, overwrite: a.overwrite === true });
      const summary = { templateId: id, songIds: ids, cost: p.cost, skipped: p.skipped, warnings: p.warnings, songs: p.songs.map(s => ({ songId: s.songId, changed: s.changed, lanes: s.tracks.length })) };
      return holdMcpPlan('template', p, summary, allowOverLimit => ({ ...summary, ...applied(service.applyTemplatePlan(p, { allowOverLimit })) }));
    },
  },
];
