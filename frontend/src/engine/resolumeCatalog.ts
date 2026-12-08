import type { ResolumeCatalog, ResolumeClip, ResolumeEffect, ResolumeId, ResolumeLayer, ResolumeOwner, ResolumeParameter, ResolumeValue } from './resolumeTimelineTypes';

export const resolumeObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const list = (v: unknown): unknown[] => Array.isArray(v) ? v : [];
export const resolumeId = (v: unknown): string => typeof v === 'string' ? v : typeof v === 'number' && Number.isFinite(v) ? String(v) : '';
const primitive = (v: unknown): v is ResolumeValue => typeof v === 'string' || typeof v === 'boolean' || typeof v === 'number' && Number.isFinite(v);
const nameOf = (v: unknown, fallback: string): string => { if (!resolumeObject(v)) return fallback; const n = v.display_name ?? v.name; return typeof n === 'string' ? n || fallback : resolumeObject(n) && typeof n.value === 'string' ? n.value || fallback : fallback; };
const param = (v: unknown): Record<string, unknown> | undefined => resolumeObject(v) && typeof v.valuetype === 'string' && resolumeId(v.id) ? v : undefined;
const valueOf = (v: unknown): unknown => resolumeObject(v) ? v.value : v;
const numberedLabel = (kind: string, index: number, name: string): string => new RegExp(`^${kind}\\s*${index}$`, 'i').test(name.trim()) ? `${kind} ${index}` : `${kind} ${index} · ${name}`;
const supportedType = (p: Record<string, unknown>): boolean => {
  switch (p.valuetype) {
    case 'ParamRange': return typeof p.min === 'number' && Number.isFinite(p.min) && typeof p.max === 'number' && Number.isFinite(p.max) && p.max > p.min && typeof p.value === 'number';
    case 'ParamBoolean': return typeof p.value === 'boolean';
    case 'ParamChoice': return list(p.options).length > 0 && list(p.options).every(primitive);
    case 'ParamColor': return typeof p.value === 'string' && /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(p.value);
    default: return false;
  }
};

/** Keep exact object identities and property spelling. No OSC slug or positional binding is inferred. */
export function readResolumeCatalog(input: unknown, phaseSources: Readonly<Record<string, string>> = {}, updates: Readonly<Record<string, unknown>> = {}, dials: Readonly<Record<string, number>> = {}): ResolumeCatalog | null {
  if (!resolumeObject(input) || !Array.isArray(input.layers)) return null;
  const decks = list(input.decks).filter(resolumeObject).map((d, i) => ({ id: resolumeId(d.id), name: nameOf(d, `Deck ${i + 1}`), selected: valueOf(d.selected) === true || valueOf(d.selected) === 'Selected' }));
  const selected = decks.find(d => d.selected) ?? (decks.length === 1 ? decks[0] : undefined);
  // Arena's root has no object id. The saved deck id gates this virtual root owner.
  const compositionId = resolumeId(input.id) || 'composition';
  const out: ResolumeCatalog = { compositionId, name: nameOf(input, 'Composition'), deckId: selected?.id ?? '', deckName: selected?.name ?? '', decks, layers: [], columns: [], clips: [], effects: [], parameters: [], fetchedAt: Date.now() };
  out.columns = list(input.columns).map((c, i) => ({ id: resolumeObject(c) ? resolumeId(c.id) : '', name: nameOf(c, `Column ${i + 1}`).replaceAll('#', String(i + 1)), index: i + 1 }));
  const visited = new Set<string>();
  const walk = (node: unknown, owner: ResolumeOwner, path: string, label: string, ids: ResolumeId[]): void => {
    const p0 = param(node);
    if (p0) {
      const id = resolumeId(p0.id);
      if (visited.has(id)) return;
      visited.add(id);
      const update = updates[id];
      const p = resolumeObject(update) ? { ...p0, ...update } : p0;
      const nativeStatic = phaseSources[id] === 'static' || p.phase_source === 'static';
      const supported = supportedType(p);
      const type = String(p.valuetype);
      out.parameters.push({ id, owner: { ...owner }, propertyPath: path, name: path.split('/').pop() || 'Value', label: `${label} › ${path.replaceAll('/', ' › ')}`, valueType: type,
        value: primitive(p.value) ? p.value : '', min: typeof p.min === 'number' ? p.min : undefined, max: typeof p.max === 'number' ? p.max : undefined,
        options: list(p.options).filter(primitive), units: resolumeObject(p.view) && typeof p.view.suffix === 'string' ? p.view.suffix.trim() : '',
        displayMultiplier: resolumeObject(p.view) && typeof p.view.multiplier === 'number' && Number.isFinite(p.view.multiplier) && p.view.multiplier > 0 ? p.view.multiplier : 1, static: nativeStatic,
        supported: supported && nativeStatic, unavailableReason: !supported ? `${type} is not an editable value` : !nativeStatic ? phaseSources[id] === 'dashboard' ? 'Linked to a dashboard dial in Arena' : phaseSources[id] ? 'Set the parameter phase source to Static in Arena' : 'Checking the parameter phase source…' : undefined });
      ids.push(id);
      return;
    }
    if (!resolumeObject(node)) return;
    for (const [key, child] of Object.entries(node)) {
      if (key === 'effects' || key === 'layers' || key === 'clips' || key === 'columns' || key === 'decks' || key === 'active_clip' || key === 'id') continue;
      walk(child, owner, path ? `${path}/${key}` : key, label, ids);
    }
  };
  const effectsOf = (container: Record<string, unknown>, ownerKind: ResolumeEffect['ownerKind'], ownerId: string, prefix: string, label: string): string[] => {
    const ids: string[] = [];
    const visit = (node: unknown, path: string): void => {
      if (!resolumeObject(node)) return;
      for (const [key, value] of Object.entries(node)) {
        if (key === 'effects' && Array.isArray(value)) {
          value.forEach((raw, index) => {
            if (!resolumeObject(raw) || !resolumeId(raw.id)) return;
            const id = resolumeId(raw.id), name = nameOf(raw, `Effect ${index + 1}`), parameterIds: string[] = [];
            walk(raw, { kind: 'effect', id }, '', `${label} › ${name}`, parameterIds);
            const bypass = param(raw.bypassed);
            out.effects.push({ id, name, index: index + 1, ownerKind, ownerId, path: `${path}/effects/${id}`, parameterIds, bypassParameterId: bypass ? resolumeId(bypass.id) : undefined });
            ids.push(id);
          });
        } else if (key !== 'clips' && key !== 'layers' && key !== 'active_clip') visit(value, path ? `${path}/${key}` : key);
      }
    };
    visit(container, prefix);
    return ids;
  };
  const compIds: string[] = [];
  walk(input, { kind: 'composition', id: compositionId }, '', out.name, compIds);
  effectsOf(input, 'composition', compositionId, '', out.name);
  list(input.layers).forEach((raw, li) => {
    if (!resolumeObject(raw) || !resolumeId(raw.id)) return;
    const id = resolumeId(raw.id), name = nameOf(raw, `Layer ${li + 1}`).replaceAll('#', String(li + 1)), layer: ResolumeLayer = { id, name, index: li + 1, parameterIds: [], effectIds: [] };
    walk(raw, { kind: 'layer', id }, '', numberedLabel('Layer', li + 1, name), layer.parameterIds);
    layer.effectIds = effectsOf(raw, 'layer', id, '', numberedLabel('Layer', li + 1, name));
    out.layers.push(layer);
    list(raw.clips).forEach((c, ci) => {
      // Empty slots still count toward the native column index.
      if (!resolumeObject(c) || !resolumeId(c.id)) return;
      if (!resolumeObject(c.video) && !resolumeObject(c.audio) && !resolumeObject(c.transport)) return;
      const clipId = resolumeId(c.id), column = out.columns[ci], clipName = nameOf(c, `Clip ${ci + 1}`);
      const transport = resolumeObject(c.transport) ? c.transport : {};
      const controls = resolumeObject(transport.controls) ? transport.controls : {};
      const position = param(transport.position), direction = param(controls.playdirection), transportType = String(valueOf(c.transporttype) ?? '');
      const video = resolumeObject(c.video) ? c.video : {}, info = resolumeObject(video.fileinfo) ? video.fileinfo : {};
      const ms = typeof info.duration_ms === 'number' ? info.duration_ms : position && typeof position.max === 'number' ? position.max : 0;
      // Timeline transport: StruKture drives the clip's position frame by frame. Anything else (BPM Sync …): the clip is
      // triggered at its block and cleared after it, and plays in Arena's own transport
      const positioned = transportType.toLowerCase() === 'timeline' && !!position && !!direction && ms > 0;
      const clip: ResolumeClip = { id: clipId, name: clipName, index: ci + 1, deckId: out.deckId, layerId: id, columnId: column?.id ?? '', layerName: name, columnName: column?.name ?? `Column ${ci + 1}`, layerIndex: li + 1, columnIndex: ci + 1,
        durationSec: ms / 1000, transportType, schedulable: true, trigger: !positioned, unavailableReason: undefined,
        positionParameterId: position ? resolumeId(position.id) : undefined, directionParameterId: direction ? resolumeId(direction.id) : undefined, transportTypeParameterId: param(c.transporttype) ? resolumeId((c.transporttype as Record<string, unknown>).id) : undefined,
        parameterIds: [], effectIds: [] };
      const label = `${numberedLabel('Layer', li + 1, name)} › ${numberedLabel('Column', ci + 1, clip.columnName)} › ${clipName}`;
      walk(c, { kind: 'clip', id: clipId }, '', label, clip.parameterIds);
      clip.effectIds = effectsOf(c, 'clip', clipId, '', label);
      out.clips.push(clip);
    });
  });
  linkDashboardDials(out, phaseSources, dials);
  return out;
}

/**
 * A parameter linked to a dashboard dial follows the dial, so the dial is what gets keyed: "dial N" is
 * Link N on the dashboard of whatever owns the parameter (an effect's owner for an effect parameter).
 */
function linkDashboardDials(out: ResolumeCatalog, phaseSources: Readonly<Record<string, string>>, dials: Readonly<Record<string, number>>): void {
  for (const p of out.parameters) {
    const n = dials[p.id];
    if (phaseSources[p.id] !== 'dashboard' || !Number.isInteger(n) || n < 1) continue;
    const effect = p.owner.kind === 'effect' ? out.effects.find(e => e.id === p.owner.id) : undefined;
    const container: ResolumeOwner = effect ? { kind: effect.ownerKind, id: effect.ownerId } : p.owner;
    const dial = out.parameters.find(q => q.owner.kind === container.kind && q.owner.id === container.id && q.propertyPath === `dashboard/Link ${n}`);
    if (!dial) continue;
    const where = container.kind === 'composition' ? 'the composition dashboard'
      : container.kind === 'layer' ? `Layer ${out.layers.find(l => l.id === container.id)?.index ?? ''} dashboard`
        : 'the clip dashboard';
    p.dashboardDialId = dial.id;
    p.dashboardDial = `${where} › Link ${n}`;
    p.unavailableReason = `Follows ${where}'s Link ${n} — TRANSFER keys that dial`;
  }
}

export function parameterForBinding(catalog: ResolumeCatalog, owner: ResolumeOwner, propertyPath: string): ResolumeParameter | undefined {
  return catalog.parameters.find(p => p.owner.kind === owner.kind && p.owner.id === owner.id && p.propertyPath === propertyPath);
}
/**
 * A bound lane's name: the effect and its parameter ("Mirror Quad › Opacity"), a clip's or layer's name and the control
 * ("Synth 006 › opacity", "Layer 3 › mixer › Blend Mode"), "Composition › master" — never the composition's own name,
 * nor Arena's "params" / "video" levels, which only crowded the lane.
 */
export function resolumeLaneName(p: ResolumeParameter, catalog: ResolumeCatalog): string {
  const path = p.propertyPath.split('/').filter(Boolean);
  if (path.length > 1 && (path[0] === 'params' || path[0] === 'video')) path.shift();
  const control = path.join(' › ') || p.name;
  const layerName = (id: string) => catalog.layers.find(l => l.id === id)?.name || 'Layer';
  const clipName = (id: string) => catalog.clips.find(c => c.id === id)?.name || 'Clip';
  if (p.owner.kind === 'effect') {
    const fx = catalog.effects.find(e => e.id === p.owner.id);
    const owner = fx?.ownerKind === 'clip' ? clipName(fx.ownerId) : fx?.ownerKind === 'layer' ? layerName(fx.ownerId) : '';
    return [owner, fx?.name || 'Effect', control].filter(Boolean).join(' › ');
  }
  if (p.owner.kind === 'clip') return `${clipName(p.owner.id)} › ${control}`;
  if (p.owner.kind === 'layer') return `${layerName(p.owner.id)} › ${control}`;
  return `Composition › ${control}`;
}
export function phaseCandidateIds(catalog: ResolumeCatalog): string[] {
  return catalog.parameters.filter(p => ['ParamRange', 'ParamBoolean', 'ParamChoice', 'ParamColor'].includes(p.valueType) && (p.unavailableReason?.startsWith('Checking') || p.unavailableReason?.startsWith('Set the parameter'))).map(p => p.id);
}
