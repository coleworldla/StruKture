import { invoke, isNative } from '@/bridge/juce';
import { useApp } from '@/store/app';
import { E, type KfTrack, type ParameterGroup } from './state';
import { evaluateScalar, evaluateScalarSorted, type EvalMood, type EvalTiming } from './parameterEvaluation';
import { useMoods } from './moods';
import { applyLoop, now, onReachedEnd, useTransport } from './clock';
import { useKeyframes } from './keyframes';
import { parameterForBinding } from './resolumeCatalog';
import { acceptResolumeSnapshot, armedResolumeSignature, getTimeline, readChangedComposition, relinkResolumeBindings, reservedResolumeParameter, resolumeCompositionGeneration, setResolumeLive, useResolumeTimeline } from './resolumeTimeline';
import { isBlackout, onPanic } from './perform';
import { registerTransportOwner } from './transportOut';
import { isStandbyNow } from './backupGate';
import { log } from '@/log/log';
import type { ResolumeCatalog, ResolumeNativeProgram, ResolumeNativeSnapshot, ResolumeParameter, ResolumeProgramTrack, ResolumeSongTimeline, ResolumeTimelineBinding, ResolumeValue } from './resolumeTimelineTypes';

export const RESOLUME_SAMPLE_RATE = 60;
export const MAX_RESOLUME_PROGRAM_SAMPLES = 2_000_000;
export interface ResolumeBakeContext { generation: number; durationSec: number; timing: EvalTiming; tracks: readonly KfTrack[]; groups: readonly ParameterGroup[]; moods: readonly EvalMood[] }
export interface ResolumeProgramResult { program: ResolumeNativeProgram | null; issues: string[] }
const clamp = (v: number): number => Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0));

export function normalizedResolumeValue(p: ResolumeParameter, components: readonly number[]): ResolumeValue {
  const v = clamp(components[0] ?? 0);
  switch (p.valueType) {
    case 'ParamBoolean': return v >= 0.5;
    case 'ParamChoice': { const options = p.options ?? []; return options[Math.round(v * Math.max(0, options.length - 1))] ?? ''; }
    case 'ParamColor': return '#' + Array.from({ length: 4 }, (_, i) => Math.round(clamp(components[i] ?? (i === 3 ? 1 : 0)) * 255).toString(16).padStart(2, '0')).join('');
    default: return (p.min ?? 0) + v * ((p.max ?? 1) - (p.min ?? 0));
  }
}
/** The final sample is at the exact end, including a shorter final interval. */
export function sampleResolumeSpan(startSec: number, endSec: number, sample: (songSeconds: number) => ResolumeValue): ResolumeValue[] {
  const count = Math.ceil((endSec - startSec) * RESOLUME_SAMPLE_RATE);
  return Array.from({ length: count + 1 }, (_, i) => sample(i === count ? endSec : startSec + i / RESOLUME_SAMPLE_RATE));
}
function bindingTrack(b: ResolumeTimelineBinding, p: ResolumeParameter, start: number, end: number, c: ResolumeBakeContext): ResolumeProgramTrack | null {
  const tracks = b.trackIds.map(id => c.tracks.find(t => t.id === id));
  if (tracks.some(t => !t) || tracks.length !== (p.valueType === 'ParamColor' ? 4 : 1)) return null;
  const constants = b.trackIds.map(id => c.groups.flatMap(g => g.components).find(component => component.scalarTrackId === id)?.constantValue ?? 0);
  const sorted = tracks.map(t => t!.keys.every((key, i, keys) => i === 0 || key[0] >= keys[i - 1][0]));
  return { parameterId: p.id, sampleRate: 60, step: p.valueType !== 'ParamRange', samples: sampleResolumeSpan(start, end, seconds => normalizedResolumeValue(p, tracks.map((t, i) => (sorted[i] ? evaluateScalarSorted : evaluateScalar)({ ...t!, smooth: t!.smooth !== false }, c.timing, c.moods, seconds, constants[i])))) };
}

/** Pure compiler: live playback receives exactly the evaluator that KEYFRAMES uses. */
export function compileResolumeProgram(timeline: ResolumeSongTimeline, catalog: ResolumeCatalog, c: ResolumeBakeContext): ResolumeProgramResult {
  const issues: string[] = [];
  const program: ResolumeNativeProgram = { generation: c.generation, deckId: catalog.deckId, durationSec: c.durationSec, placements: [], globals: [] };
  if (!Number.isFinite(c.durationSec) || c.durationSec <= 0) return { program: null, issues: ['The song duration is unavailable.'] };
  if (timeline.placements.length && timeline.deckId && timeline.deckId !== catalog.deckId) issues.push('Open the saved timeline’s deck in Arena.');
  const bindings = new Map<string, { binding: ResolumeTimelineBinding; parameter: ResolumeParameter }[]>();
  let sampleBudget = 0;
  const account = (start: number, end: number) => { sampleBudget += Math.ceil((end - start) * 60) + 1; if (sampleBudget > MAX_RESOLUME_PROGRAM_SAMPLES) throw new Error('This timeline exceeds the live automation sample limit. Shorten it or transfer fewer parameters.'); };
  try {
    for (const b of timeline.bindings) {
      if (timeline.placements.some(p => p.id === b.scopeId && p.muted)) continue;
      // its lanes deleted in KEYFRAMES (or undone there): the parameter is no longer automated — Arena keeps it, LIVE
      // still arms; TRANSFER makes new lanes
      if (!b.trackIds.some(id => c.tracks.some(t => t.id === id))) continue;
      const p = parameterForBinding(catalog, b.owner, b.propertyPath);
      if (!p) { issues.push(`${b.label}: Arena target is missing; rebind it.`); continue; }
      if (!p.supported || !p.static) { issues.push(`${b.label}: ${p.unavailableReason ?? 'set its phase source to Static in Arena'}.`); continue; }
      if (p.valueType !== b.valueType) { issues.push(`${b.label}: parameter type changed; transfer it again.`); continue; }
      if (reservedResolumeParameter(p, catalog, timeline)) { issues.push(`${b.label}: this parameter is owned by Timeline playback.`); continue; }
      const list = bindings.get(b.scopeId) ?? []; list.push({ binding: b, parameter: p }); bindings.set(b.scopeId, list);
    }
    for (let i = 0; i < timeline.placements.length; i++) {
      const p = timeline.placements[i], clip = catalog.clips.find(x => x.id === p.clipId);
      if (!clip || clip.layerId !== p.layerId) { issues.push(`${p.name}: clip or source layer is missing.`); continue; }
      const trigger = !!clip.trigger;
      if (!clip.schedulable || (!trigger && (!clip.positionParameterId || !clip.directionParameterId))) { issues.push(`${p.name}: ${clip.unavailableReason ?? 'clip transport must be Timeline'}.`); continue; }
      if (p.startSec < 0 || p.endSec <= p.startSec || p.endSec > c.durationSec + 1e-9 || (!trigger && (p.sourceInSec < 0 || p.sourceInSec >= clip.durationSec))) { issues.push(`${p.name}: placement timing or source in is outside its range.`); continue; }
      if (!p.muted && timeline.placements.slice(0, i).some(other => !other.muted && other.layerId === p.layerId && p.startSec < other.endSec && p.endSec > other.startSec)) { issues.push(`${p.name}: two clips overlap on one Arena layer.`); continue; }
      if (!trigger) account(p.startSec, p.endSec);
      const position: ResolumeProgramTrack | null = trigger || !clip.positionParameterId ? null : { parameterId: clip.positionParameterId, sampleRate: 60, step: true, samples: sampleResolumeSpan(p.startSec, p.endSec, seconds => {
        const offset = p.sourceInSec + seconds - p.startSec;
        return (p.loop ? ((offset % clip.durationSec) + clip.durationSec) % clip.durationSec : Math.min(clip.durationSec, offset)) * 1000;
      }) };
      const tracks: ResolumeProgramTrack[] = position ? [position] : [];
      for (const { binding, parameter } of bindings.get(p.id) ?? []) {
        const effect = parameter.owner.kind === 'effect' ? catalog.effects.find(e => e.id === parameter.owner.id) : undefined;
        const belongs = parameter.owner.kind === 'clip' ? parameter.owner.id === clip.id : effect?.ownerKind === 'clip' && effect.ownerId === clip.id;
        if (!belongs) { issues.push(`${binding.label}: binding belongs to another clip.`); continue; }
        account(p.startSec, p.endSec);
        const track = bindingTrack(binding, parameter, p.startSec, p.endSec, c);
        if (!track) issues.push(`${binding.label}: bound KEYFRAMES lanes are missing.`); else tracks.push(track);
      }
      program.placements.push(trigger
        ? { id: p.id, kind: 'clip', trigger: true, startSec: p.startSec, endSec: p.endSec, clipId: clip.id, layerId: clip.layerId, tracks, muted: !!p.muted }
        : { id: p.id, kind: 'clip', startSec: p.startSec, endSec: p.endSec, clipId: clip.id, layerId: clip.layerId, positionParameterId: clip.positionParameterId, directionParameterId: clip.directionParameterId, transportTypeParameterId: clip.transportTypeParameterId, tracks, muted: !!p.muted });
    }
    for (const w of timeline.effectWindows) {
      const effect = catalog.effects.find(e => e.id === w.effectId);
      if (!effect || effect.ownerKind !== 'composition' || !effect.bypassParameterId) { issues.push(`${w.name}: the composition effect has no available bypass control.`); continue; }
      if (w.startSec < 0 || w.endSec <= w.startSec || w.endSec > c.durationSec + 1e-9) { issues.push(`${w.name}: effect window is outside the song.`); continue; }
      program.placements.push({ id: w.id, kind: 'composition-effect', startSec: w.startSec, endSec: w.endSec, effectId: effect.id, bypassParameterId: effect.bypassParameterId, tracks: [], muted: !!w.muted });
    }
    const placementIds = new Set(timeline.placements.map(p => p.id));
    const globalIds = new Set<string>();
    for (const [scope, list] of bindings) {
      if (placementIds.has(scope)) continue;
      if (!/^(layer|composition|effect):/.test(scope)) { issues.push('A parameter binding has no clip placement.'); continue; }
      for (const { binding, parameter } of list) {
        const effect = parameter.owner.kind === 'effect' ? catalog.effects.find(e => e.id === parameter.owner.id) : undefined;
        if (parameter.owner.kind === 'clip' || effect?.ownerKind === 'clip') { issues.push(`${binding.label}: clip automation needs its own placement.`); continue; }
        if (globalIds.has(parameter.id)) { issues.push(`${binding.label}: this parameter has two song-wide bindings.`); continue; }
        globalIds.add(parameter.id); account(0, c.durationSec);
        const track = bindingTrack(binding, parameter, 0, c.durationSec, c);
        if (!track) issues.push(`${binding.label}: bound KEYFRAMES lanes are missing.`); else program.globals!.push(track);
      }
    }
  } catch (e) { issues.push((e as Error).message); }
  if (!program.placements.length && !program.globals?.length) issues.push('Place a clip, an effect window or transfer a parameter first.');
  return { program: issues.length ? null : program, issues };
}
export function compileActiveResolumeProgram(moods = useMoods.getState().moods): ResolumeProgramResult {
  const s = useResolumeTimeline.getState();
  if (!E.songId || !E.A || !s.catalog || !s.status) return { program: null, issues: ['Connect Arena and load an analysed song first.'] };
  return compileResolumeProgram(getTimeline(), s.catalog, { generation: s.status.generation, durationSec: E.A.dur, timing: E.A, tracks: E.kfTracks, groups: E.paramGroups, moods });
}

/**
 * What LIVE sends to Arena, as one string: a new program goes to Arena only when this changes. It is the compiled
 * program, not every lane, group and mood of the song, so a lane's height or folding a group sends nothing. MOODS are
 * read when LIVE turns on (the weights it was armed with), so moving one later never touches Arena.
 */
export function resolumeProgramSignature({ program, issues }: ResolumeProgramResult): string {
  return program ? JSON.stringify({ ...program, generation: 0 }) : `issues:${issues.join('|')}`;
}
export function resolumeTransportState(): { positionSec: number; playing: boolean; rate: number; loopEnabled: boolean; loopStartSec: number; loopEndSec: number; durationSec: number } {
  const t = useTransport.getState();
  return { positionSec: now(), playing: t.playing && !isBlackout(), rate: t.rateV / 100, loopEnabled: t.loopOn && t.loopA !== null && t.loopB !== null, loopStartSec: t.loopA ?? 0, loopEndSec: t.loopB ?? t.dur, durationSec: t.dur };
}

/** Native scheduling continues when the Browser and Timeline panels are closed or hidden. */
export function startResolumeRuntime(): () => void {
  let stopped = false, polling = false, sending = false, swapping = false, snapshotAt = 0;
  let previousSong = E.songId, programSignature = '';
  let checkProgram = true, checkedAt = 0;
  /** the MOODS weights LIVE was armed with: the program was baked with these */
  let armedMoods: ReturnType<typeof useMoods.getState>['moods'] | null = null;
  // Drawing/scrolling also bumps KEYFRAMES.rev; compare data only after an editor revision, never at the transport rate.
  const stopKeys = useKeyframes.subscribe(() => { checkProgram = true; });
  const stopMoods = useMoods.subscribe(() => { checkProgram = true; });
  const stopPanic = onPanic(() => { void setResolumeLive(false); });
  const stopOwner = registerTransportOwner(app => {
    const s = useResolumeTimeline.getState();
    return s.live && !!s.status?.armed && app.preset === 'resolume' && app.host.trim().toLowerCase() === s.host.trim().toLowerCase();
  });
  const tick = async () => {
    if (stopped || !isNative()) return;
    const s = useResolumeTimeline.getState();
    if (!s.status?.connected && !s.status?.connecting) return;
    if (E.songId !== previousSong) {
      previousSong = E.songId; programSignature = '';
      // a STANDBY computer (BACKUP [0.43.0]) only reads Arena: a song switch it follows has nothing of its own to disarm
      if (s.live || (!isStandbyNow() && (s.busy || s.status?.armed || s.status?.arming))) await setResolumeLive(false);
      useResolumeTimeline.setState(st => ({ selectedPlacementId: null, selectedWindowId: null, rev: st.rev + 1 }));
      // the song's lanes find their Arena parameters again, as at CONNECT
      if (s.catalog && !s.busy) relinkResolumeBindings();
    }
    if (s.live && E.songId) {
      if (useTransport.getState().playing && now() >= useTransport.getState().dur - 0.001) onReachedEnd();
      applyLoop();
      let edited: ResolumeProgramResult | null = null;
      // at most every 300 ms: comparing means compiling, and a drag in KEYFRAMES changes the store at the frame rate
      if ((checkProgram || !programSignature) && !swapping && performance.now() - checkedAt >= 300) {
        checkProgram = false;
        checkedAt = performance.now();
        armedMoods ??= useMoods.getState().moods;
        const built = compileActiveResolumeProgram(armedMoods);
        const signature = resolumeProgramSignature(built);
        // the first look compares with what LIVE ON sent: an edit made while it was arming is not lost
        if (!programSignature) programSignature = armedResolumeSignature() || signature;
        if (signature !== programSignature) { programSignature = signature; edited = built; }
      }
      if (edited) await sendEdited(edited);
      else {
        if (!sending) {
          sending = true;
          try { await invoke('resolumeTimelineTransport', [resolumeTransportState()]); }
          catch (e) { await setResolumeLive(false); useResolumeTimeline.setState({ error: (e as Error).message, live: false }); log('warn', 'resolume', (e as Error).message); }
          finally { sending = false; }
        }
      }
    } else { programSignature = ''; checkProgram = true; armedMoods = null; }
    if (!polling && performance.now() - snapshotAt >= 500) {
      polling = true; snapshotAt = performance.now();
      try {
        let snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineSnapshot', [false]);
        // another generation (a new connection or composition), or Arena's parameters changed under LIVE: read the catalog again
        const shown = useResolumeTimeline.getState().status, read = resolumeCompositionGeneration();
        if (!stopped && (snapshot.generation !== read || (snapshot.catalogRevision ?? 0) !== (shown?.catalogRevision ?? 0))) snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineSnapshot', []);
        if (!stopped) {
          acceptResolumeSnapshot(snapshot);
          if (resolumeCompositionGeneration() !== read) void readChangedComposition();
        }
      }
      catch (e) { if (!stopped) { await setResolumeLive(false); useResolumeTimeline.setState({ error: (e as Error).message, live: false }); log('warn', 'resolume', (e as Error).message); } }
      finally { polling = false; }
    }
  };
  /**
   * An edit while LIVE (a block moved, trimmed, added or deleted, a bound lane re-keyed, an undo): the native scheduler
   * takes the new program over without letting go of Arena. Only a program that cannot be played turns LIVE off.
   */
  const sendEdited = async (edited: ResolumeProgramResult) => {
    swapping = true;
    const off = async (reason: string) => { await setResolumeLive(false); const error = `LIVE is off — ${reason}`; useResolumeTimeline.setState({ error }); log('warn', 'resolume', error); };
    try {
      if (!edited.program || edited.issues.length) { await off(edited.issues.join(' · ') || 'this song has no Resolume timeline.'); return; }
      const installed = await invoke<ResolumeNativeSnapshot>('resolumeTimelineProgram', [edited.program]);
      if (stopped || !useResolumeTimeline.getState().live) return;
      if (installed.error) await off(installed.error);
      else acceptResolumeSnapshot(installed);
    } catch (e) { if (!stopped) await off((e as Error).message); }
    finally { swapping = false; }
  };
  const timer = setInterval(() => { void tick(); }, 50);
  let transitionQueued = false;
  const stopTransport = useTransport.subscribe(() => { if (transitionQueued) return; transitionQueued = true; queueMicrotask(() => { transitionQueued = false; void tick(); }); });
  const stopSong = useApp.subscribe((s, prev) => { if (s.activeSong !== prev.activeSong || s.songs !== prev.songs) void tick(); });
  return () => { stopped = true; clearInterval(timer); stopTransport(); stopSong(); stopKeys(); stopMoods(); stopPanic(); stopOwner(); void setResolumeLive(false); };
}
