import { useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { useApp } from '@/store/app';
import { E } from '@/engine/state';
import { connectResolumeTimeline, disconnectResolumeTimeline, getTimeline, inspectResolumeParameterPhase, refreshResolumeTimeline, reservedResolumeReason, setResolumeTimelineSelection, transferParameterToKeyframes, useResolumeTimeline } from '@/engine/resolumeTimeline';
import './resolumeTimeline.css';

export const RESOLUME_SOURCE_MIME = 'application/x-strukture-resolume-source';
export interface ResolumeDragSource { kind: 'clip' | 'effect'; id: string }
export function resolumeSourceName(name: string | undefined, kind: 'layer' | 'column', index: number): string {
  // a placement saved without a name (an older or hand-edited project) must not take the whole window down
  return !name || name.toLowerCase().replace(/\s/g, '') === `${kind}${index}` ? '' : name;
}
type Catalog = NonNullable<ReturnType<typeof useResolumeTimeline.getState>['catalog']>;
type Parameter = Catalog['parameters'][number];
const thumbnails = new Map<string, Promise<string | null>>();
const thumbnailQueue: { clipId: string; resolve: (url: string | null) => void }[] = [];
let thumbnailRequests = 0;
function pumpThumbnails() {
  while (thumbnailRequests < 3 && thumbnailQueue.length) {
    const job = thumbnailQueue.shift()!; thumbnailRequests++;
    void invoke<{ ok: boolean; clipId: string; dataUrl?: string }>('resolumeTimelineThumbnail', [job.clipId]).then((r) => job.resolve(r.ok && r.clipId === job.clipId && /^data:image\/(?:png|jpeg|webp);base64,/.test(r.dataUrl ?? '') ? r.dataUrl! : null), () => job.resolve(null)).finally(() => { thumbnailRequests--; pumpThumbnails(); });
  }
}
function thumbnailFor(clipId: string, connection: string): Promise<string | null> {
  const key = `${connection}/${clipId}`;
  const found = thumbnails.get(key); if (found) return found;
  const promise = new Promise<string | null>((resolve) => { thumbnailQueue.push({ clipId, resolve }); pumpThumbnails(); });
  thumbnails.set(key, promise);
  if (thumbnails.size > 128) thumbnails.delete(thumbnails.keys().next().value!);
  return promise;
}

/** Only images returned by Arena are displayed; unavailable thumbnails keep a source glyph. */
export function ResolumeClipThumbnail({ clipId, connection, className = '' }: { clipId: string; connection: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!isNative() || !hasNativeFunction('resolumeTimelineThumbnail')) return;
    let alive = true, requested = false;
    const load = () => { if (requested) return; requested = true; void thumbnailFor(clipId, connection).then((image) => { if (alive) setUrl(image); }); };
    const observer = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) { load(); observer?.disconnect(); } }, { rootMargin: '80px' });
    if (observer && ref.current) observer.observe(ref.current); else load();
    return () => { alive = false; observer?.disconnect(); };
  }, [clipId, connection]);
  return <span className={`rzb-source-icon thumbnail ${className}`} ref={ref}>{url ? <img src={url} alt="" draggable={false} onError={() => setUrl(null)} /> : '▶'}</span>;
}

function sourceDrag(e: DragEvent, source: ResolumeDragSource) {
  e.dataTransfer.setData(RESOLUME_SOURCE_MIME, JSON.stringify(source));
  e.dataTransfer.effectAllowed = 'copy';
  e.stopPropagation();
}

function valueLabel(p: Parameter): string {
  if (typeof p.value === 'number') return `${Number((p.value * (p.valueType === 'ParamRange' ? p.displayMultiplier ?? 1 : 1)).toFixed(3))}${unitSuffix(p)}`;
  if (typeof p.value === 'boolean') return p.value ? 'ON' : 'OFF';
  if (p.value == null) return '—';
  return typeof p.value === 'object' ? JSON.stringify(p.value) : String(p.value);
}

/** every word of the search somewhere in `text` — "synth 006 blend" finds Synth 006's blend modes */
export function matchesResolumeSearch(search: string, text: string): boolean {
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hay = text.toLowerCase();
  return words.every((w) => hay.includes(w));
}
/** what a parameter does when its name does not say it — the blend modes look alike and act very differently */
export function resolumeParameterNote(p: Parameter): string {
  if (/(^|\/)transition\/blend_mode$/.test(p.propertyPath)) return 'Transition blend: used only while Arena crossfades into this (a transition longer than 0). For how it mixes with the layers below, key video › mixer › Blend Mode.';
  if (/(^|\/)mixer\/Blend Mode$/.test(p.propertyPath)) return p.owner.kind === 'clip'
    ? 'How this clip mixes with the layers below — Layer Determined follows its layer’s Blend Mode. Some blend modes bring parameters of their own.'
    : 'How this mixes with what is below it. Some blend modes bring parameters of their own.';
  return '';
}
/** the owner part of a parameter's label: "Layer 3 › Column 6 · AV 006 › Synth 006" */
function ownerLabel(p: Parameter): string {
  const parts = p.label.split(' › ');
  return parts.slice(0, Math.max(1, parts.length - p.propertyPath.split('/').length)).join(' › ');
}
const PARAMETER_HITS = 60;
function unitSuffix(p: Parameter): string { return p.units ? p.units === '%' || p.units === '°' ? p.units : ` ${p.units}` : ''; }

function rangeLabel(p: Parameter): string {
  if (p.propertyPath === 'bypassed') return 'ON = BYPASSED · OFF = ACTIVE';
  if (p.options?.length) return p.options.join(' · ');
  if (p.min != null && p.max != null) { const multiplier = p.valueType === 'ParamRange' ? p.displayMultiplier ?? 1 : 1; return `${Number((p.min * multiplier).toFixed(3))}–${Number((p.max * multiplier).toFixed(3))}${unitSuffix(p)}`; }
  return p.valueType.replace(/^Param/, '');
}

/** A standalone dock body. Parameter transfers reveal the existing KEYFRAMES panel. */
export function ResolumeBrowserPanel() {
  const state = useResolumeTimeline();
  const ready = useApp((s) => s.ready);
  useApp((s) => s.activeSong);
  useApp((s) => s.analysisRev);
  const [host, setHost] = useState(state.host || '127.0.0.1');
  const [port, setPort] = useState(String(state.port || 8080));
  const [tab, setTab] = useState<'clips' | 'effects'>('clips');
  const [query, setQuery] = useState('');
  const [parameterQuery, setParameterQuery] = useState('');
  const [feedback, setFeedback] = useState('');
  const [transferring, setTransferring] = useState(false);
  const parameterList = useRef<HTMLDivElement>(null);
  const selectedParameter = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const list = parameterList.current, parameter = selectedParameter.current;
    if (!list || !parameter) return;
    const top = parameter.offsetTop, bottom = top + parameter.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, [state.selectedParameterId]);
  useEffect(() => { if (state.host) setHost(state.host); if (state.port) setPort(String(state.port)); }, [state.host, state.port]);
  const catalog = state.catalog;
  const timeline = getTimeline();
  const placement = timeline.placements.find((p) => p.id === state.selectedPlacementId);
  const clip = catalog?.clips.find((c) => c.id === (state.selectedClipId || placement?.clipId));
  const effect = catalog?.effects.find((fx) => fx.id === state.selectedEffectId);
  const layer = catalog?.layers.find((l) => l.id === state.selectedLayerId);
  // the composition's own controls (master, crossfader …) are reached from the search
  const composition = !effect && !clip && !layer && catalog?.parameters.find((p) => p.id === state.selectedParameterId)?.owner.kind === 'composition';
  const parameterIds = effect?.parameterIds ?? clip?.parameterIds ?? layer?.parameterIds ?? (composition ? catalog!.parameters.filter((p) => p.owner.kind === 'composition').map((p) => p.id) : []);
  const parameters = useMemo(() => catalog?.parameters.filter((p) => parameterIds.includes(p.id)) ?? [], [catalog, parameterIds]);
  const shownParameters = parameterQuery.trim() ? parameters.filter((p) => matchesResolumeSearch(parameterQuery, `${p.propertyPath.replaceAll('/', ' ')} ${p.name}`)) : parameters;
  const selected = parameters.find((p) => p.id === state.selectedParameterId);
  // a dashboard-linked parameter is keyed through its dial
  const dial = selected?.dashboardDialId ? catalog?.parameters.find((p) => p.id === selected.dashboardDialId) : undefined;
  const target = dial ?? selected;
  const compatiblePlacement = placement && (!clip || placement.clipId === clip.id) ? placement : undefined;
  const parameterNeedsClip = dial ? dial.owner.kind === 'clip' : selected?.owner.kind === 'clip' || (effect?.ownerKind === 'clip');
  const reserved = target && catalog ? reservedResolumeReason(target, catalog) : '';
  const transferReason = !ready || !E.songId ? 'Load a song before transferring parameters.'
    : !selected || !target ? 'Select a parameter to transfer.'
      : !target.supported ? target.unavailableReason || 'This parameter cannot be automated.'
        : reserved ? reserved
        : parameterNeedsClip && !compatiblePlacement ? 'Place this clip on the timeline and select that placement first.' : '';
  const transferHint = dial && selected ? `${selected.name} follows ${selected.dashboardDial} — the lane keys that dial, and Arena moves everything linked to it.` : '';
  const search = query.trim().toLowerCase();
  const matches = (text: string) => !search || matchesResolumeSearch(search, text);
  // two letters or more also search every control of the composition: pick one to transfer it
  const parameterHits = search.length >= 2 && catalog ? catalog.parameters.filter((p) => matchesResolumeSearch(search, `${p.label} ${p.propertyPath.replaceAll('/', ' ')}`)) : [];
  const groups = catalog?.layers.map((l) => ({ layer: l, clips: catalog.clips.filter((c) => c.layerId === l.id && matches(`${c.name} ${c.layerName} ${c.columnName} layer ${c.layerIndex} column ${c.columnIndex}`)) })).filter((g) => g.clips.length) ?? [];
  const effects = catalog?.effects.filter((fx) => matches(`${fx.name} ${fx.ownerKind} ${fx.path}`)) ?? [];
  const title = effect ? `${effect.name} · ${effect.ownerKind === 'composition' ? 'ALL LAYERS' : effect.ownerKind === 'layer' ? 'LAYER EFFECT' : 'CLIP EFFECT'}`
    : clip ? `${clip.name} · LAYER ${clip.layerIndex} · COLUMN ${clip.columnIndex}` : layer ? `LAYER ${layer.index} · ${layer.name}` : composition ? `${catalog?.name || 'COMPOSITION'} · COMPOSITION` : 'SELECT A CLIP OR EFFECT';
  const note = selected ? resolumeParameterNote(selected) : '';

  /** a search hit: select what owns it (and a placement of its clip, so TRANSFER is ready) and the parameter */
  function selectParameterHit(p: Parameter) {
    if (!catalog) return;
    setFeedback(''); setParameterQuery('');
    const fx = p.owner.kind === 'effect' ? catalog.effects.find((e) => e.id === p.owner.id) : undefined;
    const clipId = p.owner.kind === 'clip' ? p.owner.id : fx?.ownerKind === 'clip' ? fx.ownerId : null;
    const layerId = p.owner.kind === 'layer' ? p.owner.id : fx?.ownerKind === 'layer' ? fx.ownerId : null;
    const placement = clipId ? timeline.placements.find((x) => x.clipId === clipId && x.id === state.selectedPlacementId) ?? timeline.placements.find((x) => x.clipId === clipId) : undefined;
    setResolumeTimelineSelection({ selectedEffectId: fx?.id ?? null, selectedClipId: clipId, selectedLayerId: layerId, selectedParameterId: p.id, selectedPlacementId: placement?.id ?? null, selectedWindowId: null });
    if (!p.supported && /phase source|dashboard dial|Follows /.test(p.unavailableReason ?? '')) void inspectResolumeParameterPhase(p.id);
  }
  function selectClip(id: string) {
    setFeedback('');
    const matching = timeline.placements.find((p) => p.clipId === id && p.id === state.selectedPlacementId);
    setResolumeTimelineSelection({ selectedClipId: id, selectedEffectId: null, selectedLayerId: null, selectedParameterId: null, selectedPlacementId: matching?.id ?? null, selectedWindowId: null });
  }

  return <div className="rzb-panel">
    {/* BACKUP [0.43.0] X7: a STANDBY connects to the LIVE computer's Arena read-only (data-standby-ok) — RESOLUME LIVE stays held */}
    <form className="rzb-connect" data-standby-ok="" onSubmit={(e) => { e.preventDefault(); setFeedback(''); void connectResolumeTimeline(host.trim(), Number(port)); }}>
      <label>HOST<input aria-label="Resolume host" value={host} spellCheck={false} onChange={(e) => setHost(e.target.value)} /></label>
      <label className="rzb-port">PORT<input aria-label="Resolume webserver port" type="number" min={1} max={65535} value={port} onChange={(e) => setPort(e.target.value)} /></label>
      <button className="rz-btn cyan" disabled={state.busy || !host.trim() || !Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535}>{state.busy ? 'READING…' : 'CONNECT'}</button>
      <button className="rz-btn" type="button" disabled={state.busy || !catalog} title="Read the loaded composition and parameters again" onClick={() => { void refreshResolumeTimeline(); }}>↻</button>
    </form>
    <div className="rzb-connection" aria-live="polite">
      <span className={`rz-dot${state.status?.connected ? ' connected' : ''}`} />
      <span>{state.busy ? 'Reading Arena…' : state.status?.connected ? 'ARENA CONNECTED' : catalog ? 'CATALOG LOADED · OUTPUT OFFLINE' : 'ARENA DISCONNECTED'}</span>
      {catalog && <button className="rz-link" onClick={() => { void disconnectResolumeTimeline(); }}>DISCONNECT</button>}
    </div>
    {state.error && <div role="alert" className="rz-message error">{state.error}</div>}
    <div className="rzb-tabs" role="tablist" aria-label="Resolume source types">
      <button role="tab" aria-selected={tab === 'clips'} className={tab === 'clips' ? 'on' : ''} onClick={() => setTab('clips')}>CLIPS <span>{catalog?.clips.length ?? 0}</span></button>
      <button role="tab" aria-selected={tab === 'effects'} className={tab === 'effects' ? 'on' : ''} onClick={() => setTab('effects')}>EFFECTS <span>{catalog?.effects.length ?? 0}</span></button>
    </div>
    <div className="rzb-search"><input aria-label="Search loaded Resolume sources" value={query} placeholder="Search clips, effects and parameters…" onChange={(e) => setQuery(e.target.value)} /></div>
    {catalog && <div className="rzb-deck">{catalog.name} <span>DECK {catalog.deckName || catalog.deckId}</span></div>}
    <div className="rzb-sources" role="tabpanel" aria-label={tab === 'clips' ? 'Loaded clips' : 'Loaded effects'}>
      {parameterHits.length > 0 && <section className="rzb-source-group rzb-param-hits" aria-label="Matching parameters">
        <h3>PARAMETERS <span>{parameterHits.length > PARAMETER_HITS ? `${PARAMETER_HITS} of ${parameterHits.length} — type more to narrow` : parameterHits.length}</span></h3>
        {parameterHits.slice(0, PARAMETER_HITS).map((p) => <button key={p.id} className={`rzb-param-hit${selected?.id === p.id ? ' selected' : ''}${!p.supported ? ' unavailable' : ''}`} title={resolumeParameterNote(p) || p.unavailableReason || p.label} onClick={() => selectParameterHit(p)}>
          <strong>{p.propertyPath.replaceAll('/', ' › ') || p.name}{/transition\/blend_mode$/.test(p.propertyPath) && <em> CROSSFADE ONLY</em>}</strong><span>{ownerLabel(p)}</span>
        </button>)}
      </section>}
      {!catalog ? <div className="rz-empty"><strong>{state.busy ? 'READING ARENA' : 'CONNECT TO ARENA'}</strong><span>Enable Arena › Preferences › Webserver, then connect to discover loaded clips, effects and parameters.</span></div>
        : tab === 'clips' ? groups.length ? groups.map(({ layer: l, clips }) => <section className="rzb-source-group" key={l.id}>
          <h3><button className="rzb-layer" title={`Browse Layer ${l.index}${resolumeSourceName(l.name, 'layer', l.index) ? ` · ${l.name}` : ''} parameters`} onClick={() => { setFeedback(''); setResolumeTimelineSelection({ selectedLayerId: l.id, selectedClipId: null, selectedEffectId: null, selectedParameterId: null, selectedPlacementId: null, selectedWindowId: null }); }}>LAYER {l.index} <span>{resolumeSourceName(l.name, 'layer', l.index)}</span></button></h3>
          {clips.map((c) => <button key={c.id} className={`rzb-source${clip?.id === c.id && !effect ? ' selected' : ''}${!c.schedulable ? ' unavailable' : ''}`} draggable={c.schedulable} onDragStart={(e) => sourceDrag(e, { kind: 'clip', id: c.id })} onClick={() => selectClip(c.id)} title={c.schedulable ? `Drag onto any RESOLUME TIMELINE layer · plays on Arena layer ${c.layerIndex}, column ${c.columnIndex}${c.trigger ? ` · ${c.transportType || 'not Timeline'} transport: triggered at its block, cleared after it` : ' · Timeline transport: positioned frame by frame'}` : c.unavailableReason}>
            <ResolumeClipThumbnail clipId={c.id} connection={`${state.host}:${state.port}:${state.status?.generation ?? 0}`} /><span className="rzb-source-copy"><strong>{c.name}</strong><span>LAYER {c.layerIndex} · COLUMN {c.columnIndex}{resolumeSourceName(c.columnName, 'column', c.columnIndex) ? ` · ${c.columnName}` : ''}{c.trigger ? ` · TRIGGER (${c.transportType || 'own transport'})` : ''}</span>{!c.schedulable && <span className="rz-warn">{c.unavailableReason}</span>}</span><span className="rzb-duration">{c.durationSec ? `${c.durationSec.toFixed(1)}s` : 'SOURCE'}</span>
          </button>)}
        </section>) : <div className="rz-empty">{search ? 'No loaded clips match this search.' : 'This deck has no loaded clips.'}</div>
          : effects.length ? (['composition', 'layer', 'clip'] as const).map((scope) => {
            const scoped = effects.filter((fx) => fx.ownerKind === scope);
            return scoped.length ? <section className="rzb-source-group" key={scope}><h3>{scope === 'composition' ? 'COMPOSITION FX · ALL LAYERS' : scope === 'layer' ? 'LAYER FX' : 'CLIP FX'}</h3>{scoped.map((fx) => {
              const ownerClip = catalog.clips.find((c) => c.id === fx.ownerId);
              const ownerLayer = catalog.layers.find((l) => l.id === fx.ownerId);
              const schedulable = scope === 'composition' && !!fx.bypassParameterId;
              return <button className={`rzb-source effect${effect?.id === fx.id ? ' selected' : ''}`} key={fx.id} draggable={schedulable} onDragStart={(e) => sourceDrag(e, { kind: 'effect', id: fx.id })} onClick={() => { setFeedback(''); setResolumeTimelineSelection({ selectedEffectId: fx.id, selectedClipId: ownerClip?.id ?? null, selectedLayerId: ownerLayer?.id ?? null, selectedParameterId: null, selectedWindowId: null }); }} title={schedulable ? 'Drag onto COMPOSITION FX to schedule this existing effect' : scope === 'composition' ? 'No exposed bypass control — parameters remain available for automation' : 'Select to transfer parameters; this effect retains its native owner'}><span className="rzb-source-icon">FX</span><span className="rzb-source-copy"><strong>{fx.name}</strong><span>{scope === 'composition' ? 'ALL LAYERS' : ownerClip ? `LAYER ${ownerClip.layerIndex} · COLUMN ${ownerClip.columnIndex} · ${ownerClip.name}` : ownerLayer ? `LAYER ${ownerLayer.index} · ${ownerLayer.name}` : fx.path}</span></span></button>;
            })}</section> : null;
          }) : <div className="rz-empty">{search ? 'No existing effects match this search.' : 'No effects are loaded in this composition.'}</div>}
    </div>
    <div className="rzb-parameters">
      <div className="rzb-parameter-head"><strong>PARAMETERS</strong><span title={title}>{title}</span>
        {parameters.length > 0 && <input aria-label="Filter these parameters" value={parameterQuery} placeholder={`Filter ${parameters.length} parameters…`} onChange={(e) => setParameterQuery(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setParameterQuery(''); }} />}
      </div>
      <div className="rzb-parameter-list" ref={parameterList}>
        {!parameters.length ? <div className="rz-empty small">{clip || effect || layer ? 'No exposed parameters on this source.' : 'Select a loaded clip, layer or effect to discover its controls — or search for a parameter above.'}</div>
          : !shownParameters.length ? <div className="rz-empty small">No parameter here matches “{parameterQuery.trim()}”.</div> : shownParameters.map((p) => <button key={p.id} ref={selected?.id === p.id ? selectedParameter : undefined} className={`rzb-param${selected?.id === p.id ? ' selected' : ''}${!p.supported ? ' unavailable' : ''}`} onClick={() => {
          setFeedback('');
          setResolumeTimelineSelection({ selectedParameterId: p.id });
          // the phase source read at CONNECT may be stale (set to Static, or linked to the dashboard, since): ask Arena again (read-only)
          if (!p.supported && /phase source|dashboard dial|Follows /.test(p.unavailableReason ?? '')) void inspectResolumeParameterPhase(p.id);
        }} title={p.unavailableReason || `${p.label}${p.valueType === 'ParamRange' ? ` · native value ${p.value}` : ''}`}><span className="rzb-param-name">{p.propertyPath.replaceAll('/', ' › ') || p.name}{/transition\/blend_mode$/.test(p.propertyPath) && <em className="rzb-param-tag"> CROSSFADE ONLY</em>}</span><span className="rzb-param-value">{valueLabel(p)}</span><span className={`rzb-param-range${p.supported && p.valueType === 'ParamChoice' ? ' choice-summary' : ''}`} title={p.supported && p.valueType === 'ParamChoice' ? rangeLabel(p) : undefined}>{p.supported ? rangeLabel(p) : p.dashboardDial ? `VIA DASHBOARD › ${p.dashboardDial.split(' › ').pop()}` : p.unavailableReason || 'Unavailable'}</span></button>)}
      </div>
      <div className="rzb-transfer">
        <button className="rz-btn pink rz-transfer-button" disabled={!!transferReason || transferring} title={transferReason || 'Create or reveal a bound lane in the existing KEYFRAMES editor'} onClick={async () => { if (!selected) return; setTransferring(true); setFeedback(''); try { const id = await transferParameterToKeyframes(selected.id, parameterNeedsClip ? compatiblePlacement?.id : undefined); setFeedback(id ? 'Parameter transferred — edit its lane in KEYFRAMES.' : useResolumeTimeline.getState().error || 'Parameter transfer could not be completed.'); } catch (e) { setFeedback(e instanceof Error ? e.message : 'Parameter transfer could not be completed.'); } finally { setTransferring(false); } }}>TRANSFER PARAMETER TO KEYFRAME</button>
        <span role="status">{feedback || transferReason || transferHint || note || 'Current value becomes a constant. Add keys in KEYFRAMES.'}</span>
      </div>
    </div>
  </div>;
}
