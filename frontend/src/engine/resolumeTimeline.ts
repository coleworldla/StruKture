import { create } from 'zustand';
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { useApp } from '@/store/app';
import { E, allSongData, songDataFor, type KfTrack, type ParameterGroup } from './state';
import { runUndoTransaction } from './notes';
import { createParameters, newParamId, type NewParameter } from './parameterGroups';
import { makeBeatToSeconds, makeSecondsToBeat } from './tempoMap';
import { refreshKeyframes } from './keyframes';
import { markProjectDirty, useProject } from './projectStore';
import { scheduleSongRecordWrite } from './libraryStore';
import { log } from '@/log/log';
import { isStandbyNow } from './backupGate';
import { resolumeHostFromSettings } from './resolume';
import { parameterForBinding, phaseCandidateIds, readResolumeCatalog, resolumeLaneName, resolumeObject } from './resolumeCatalog';
import { compileActiveResolumeProgram, resolumeProgramSignature, resolumeTransportState } from './resolumeRuntime';
import { emptyResolumeTimeline, type ResolumeCatalog, type ResolumeClipPlacement, type ResolumeEffectWindow, type ResolumeNativeSnapshot, type ResolumeOwner, type ResolumeParameter, type ResolumeSongTimeline, type ResolumeTimelineBinding } from './resolumeTimelineTypes';
import { laneLocked } from './kfGroups';

interface ResolumeTimelineSelection {
  selectedRowId: string | null; selectedClipId: string | null; selectedLayerId: string | null;
  selectedPlacementId: string | null; selectedEffectId: string | null; selectedWindowId: string | null; selectedParameterId: string | null;
}
export interface ResolumeTimelineState extends ResolumeTimelineSelection {
  host: string; port: number; catalog: ResolumeCatalog | null; status: ResolumeNativeSnapshot | null;
  error: string; busy: boolean; live: boolean; rev: number;
}
const clearSelection: ResolumeTimelineSelection = { selectedRowId: null, selectedClipId: null, selectedLayerId: null, selectedPlacementId: null, selectedEffectId: null, selectedWindowId: null, selectedParameterId: null };
export const useResolumeTimeline = create<ResolumeTimelineState>(() => ({ host: '', port: 8080, catalog: null, status: null, error: '', busy: false, live: false, rev: 0, ...clearSelection }));
let connectionRequest = 0;
let composition: unknown;
let phases: Record<string, string> = {};
/** dashboard-linked parameters: the dial number Arena reports for each */
let dials: Record<string, number> = {};
let parameterUpdates: Record<string, unknown> = {};
/** the generation the composition above belongs to: a short snapshot (LIVE OFF, a new program) can bring a newer one without it */
let compositionGeneration = -1;
export const resolumeCompositionGeneration = (): number => compositionGeneration;
/** the bulk read of the phase sources: a newer one ends it */
let phaseReads = 0;
let requestedLive = false;
let liveRequest = 0;
/** the program LIVE ON sent, as resolumeProgramSignature: the runtime sends an edit made while LIVE was arming */
let armedSignature = '';
export const armedResolumeSignature = (): string => armedSignature;
const copy = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
const fail = (message: string): null => { useResolumeTimeline.setState({ error: message }); log('warn', 'resolume', message); return null; };
export const getTimeline = (songId: string | null = E.songId): ResolumeSongTimeline => songId ? songDataFor(songId).resolume ?? emptyResolumeTimeline() : emptyResolumeTimeline();
export function setResolumeTimelineSelection(patch: Partial<ResolumeTimelineSelection>): void { useResolumeTimeline.setState(patch); }
export function setResolumeTimelineTarget(host: string, port = 8080): void { useResolumeTimeline.setState({ host, port }); }

/** what the panels show of a native snapshot: a snapshot that changes none of these (only the clock and the frame count moved) redraws nothing */
const SHOWN_STATUS = ['connected', 'connecting', 'armed', 'arming', 'disarming', 'generation', 'catalogRevision', 'programReady', 'error', 'playing'] as const;

export function acceptResolumeSnapshot(snapshot: ResolumeNativeSnapshot): void {
  const before = useResolumeTimeline.getState();
  if (before.status && snapshot.generation < before.status.generation) return;
  // the runtime polls 20 times a second: without this every poll re-rendered both Resolume panels
  const catalogIn = snapshot.composition !== undefined || snapshot.parameters !== undefined || snapshot.phaseSources !== undefined || snapshot.phaseMetadata !== undefined;
  if (!catalogIn && before.status && SHOWN_STATUS.every((k) => before.status![k] === snapshot[k])) return;
  const generationChanged = before.status?.generation !== snapshot.generation;
  if (generationChanged) { phases = {}; dials = {}; parameterUpdates = {}; }
  if (snapshot.phaseSources) Object.assign(phases, snapshot.phaseSources);
  if (snapshot.phaseMetadata) for (const [id, meta] of Object.entries(snapshot.phaseMetadata)) {
    if (resolumeObject(meta) && typeof meta.dial === 'number') dials[id] = meta.dial; else delete dials[id];
  }
  if (snapshot.parameters) parameterUpdates = snapshot.parameters;
  if (snapshot.composition !== undefined) { composition = snapshot.composition; compositionGeneration = snapshot.generation; }
  const hasCatalog = snapshot.composition !== undefined || snapshot.parameters !== undefined || snapshot.phaseSources !== undefined;
  const catalog = hasCatalog ? readResolumeCatalog(composition, phases, parameterUpdates, dials) : before.catalog;
  // the native side lets go of a lost Arena a moment later: armed alone would leave LIVE lit, as nothing is polled once disconnected
  const live = requestedLive && !!snapshot.armed && snapshot.connected;
  // in the log too: a LIVE that Arena or the native side turned off, and why, was only ever on screen
  if (before.live && !live) log('warn', 'resolume', `LIVE OFF${snapshot.error ? ` — ${snapshot.error}` : ''}`);
  else if (snapshot.error && snapshot.error !== before.status?.error && snapshot.error !== before.error) log('warn', 'resolume', snapshot.error);
  useResolumeTimeline.setState({ status: snapshot, catalog: catalog ?? before.catalog, live, error: snapshot.error || before.error, rev: before.rev + 1 });
}

/** Ask Arena where one parameter's value comes from and keep the answer ('unknown' without one). Null: no longer `current`, nothing kept. */
async function askPhaseSource(parameterId: string, current: () => boolean): Promise<string | null> {
  const s = useResolumeTimeline.getState();
  let source = '', dial: number | undefined;
  try {
    const r = await invoke<{ ok?: boolean; status?: number; body?: string; error?: string }>('httpRequest', [{ method: 'GET', url: `http://${s.host}:${s.port}/api/v1/parameter/by-id/${encodeURIComponent(parameterId)}/phase-source`, timeoutMs: 5000 }]);
    const value: unknown = r.status === 200 ? JSON.parse(r.body ?? '') : null;
    if (resolumeObject(value)) {
      if (typeof value.phase_source === 'string') source = value.phase_source;
      if (typeof value.dial === 'number') dial = value.dial;
    }
  } catch { /* no answer: unknown */ }
  if (!current()) return null;
  phases[parameterId] = source || 'unknown';
  if (dial === undefined) delete dials[parameterId]; else dials[parameterId] = dial;
  return source;
}
function rebuildCatalog(): void {
  const catalog = readResolumeCatalog(composition, phases, parameterUpdates, dials);
  useResolumeTimeline.setState(st => ({ catalog: catalog ?? st.catalog, rev: st.rev + 1 }));
}
/** Phase inspection is read-only. Unknown phase sources are never treated as Static. */
export async function inspectResolumeParameterPhase(parameterId: string): Promise<boolean> {
  const request = connectionRequest;
  const source = await askPhaseSource(parameterId, () => request === connectionRequest);
  if (source === null) return false;
  rebuildCatalog();
  return source === 'static';
}
/**
 * Every phase source the catalog does not know yet, six at a time; the catalog is rebuilt once, with all of them (a
 * composition has thousands of parameters). False: another connection, composition or read took over.
 */
async function inspectCatalogPhases(): Promise<boolean> {
  const { catalog, status } = useResolumeTimeline.getState();
  if (!catalog) return false;
  const ids = phaseCandidateIds(catalog);
  const request = connectionRequest, read = ++phaseReads, generation = status?.generation;
  const current = () => request === connectionRequest && read === phaseReads && generation === useResolumeTimeline.getState().status?.generation;
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, ids.length) }, async () => { while (next < ids.length && current()) await askPhaseSource(ids[next++], current); }));
  if (!current()) return false;
  if (ids.length) rebuildCatalog();
  return true;
}
/** The composition changed in Arena (a clip, an effect, another deck): its phase sources are asked for again, and the song's lanes find their parameters [0.64.0]. */
export async function readChangedComposition(): Promise<void> {
  if (await inspectCatalogPhases()) relinkResolumeBindings();
}
export async function connectResolumeTimeline(host?: string, port?: number): Promise<void> {
  if (!isNative() || !hasNativeFunction('resolumeTimelineConnect')) { fail('Resolume Timeline connects from the StruKture desktop app.'); return; }
  const s = useResolumeTimeline.getState();
  const target = (host ?? s.host ?? '').trim() || resolumeHostFromSettings() || '127.0.0.1';
  const p = port ?? s.port;
  if (!/^[a-z0-9_.:-]+$/i.test(target) || !Number.isInteger(p) || p < 1 || p > 65535) { fail('Enter the Arena machine and a webserver port between 1 and 65535.'); return; }
  const request = ++connectionRequest;
  ++liveRequest;
  requestedLive = false;
  composition = undefined; compositionGeneration = -1; phases = {}; dials = {}; parameterUpdates = {};
  useResolumeTimeline.setState({ host: target, port: p, busy: true, error: '', live: false, catalog: null, status: null });
  try {
    let snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineConnect', [target, p]);
    for (let i = 0; i < 40 && request === connectionRequest && !snapshot.composition && !snapshot.error; i++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineSnapshot', []);
    }
    if (request !== connectionRequest) return;
    acceptResolumeSnapshot(snapshot);
    if (!snapshot.composition) fail(snapshot.error || 'Arena has not sent a composition. Enable Preferences › Webserver and check its port.');
    else await readChangedComposition();
  } catch (e) { if (request === connectionRequest) fail((e as Error).message); }
  finally { if (request === connectionRequest) useResolumeTimeline.setState({ busy: false }); }
}
export async function refreshResolumeTimeline(): Promise<void> {
  const s = useResolumeTimeline.getState();
  if (!s.status?.connected) { await connectResolumeTimeline(); return; }
  const request = connectionRequest;
  useResolumeTimeline.setState({ busy: true, error: '' });
  try {
    const snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineSnapshot', []);
    if (request !== connectionRequest) return;
    acceptResolumeSnapshot(snapshot);
    await readChangedComposition();
  } catch (e) { if (request === connectionRequest) fail((e as Error).message); }
  finally { if (request === connectionRequest) useResolumeTimeline.setState({ busy: false }); }
}
export async function disconnectResolumeTimeline(): Promise<void> {
  ++connectionRequest;
  ++liveRequest;
  requestedLive = false;
  useResolumeTimeline.setState({ live: false, busy: false });
  if (isNative()) { try { acceptResolumeSnapshot(await invoke<ResolumeNativeSnapshot>('resolumeTimelineDisconnect', [])); } catch (e) { fail((e as Error).message); } }
}
/**
 * LIVE ON / OFF. `adopt` (BACKUP [0.43.0], a takeover): Arena already plays this song's clips from the other computer, so
 * arming takes over what plays — no clip is launched again, nothing restarts (`resolumeTimelineArm` gets [true, true]).
 */
export async function setResolumeLive(on: boolean, opts: { adopt?: boolean } = {}): Promise<boolean> {
  const request = ++liveRequest;
  const connection = connectionRequest;
  const songId = E.songId;
  const current = () => {
    if (request === liveRequest && connection === connectionRequest && on && songId !== E.songId) void setResolumeLive(false);
    return request === liveRequest && connection === connectionRequest && (!on || songId === E.songId);
  };
  const disarm = async (): Promise<boolean> => {
    let snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineArm', [false]);
    for (let i = 0; i < 100 && current() && (snapshot.armed || snapshot.arming || snapshot.disarming); i++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineSnapshot', [false]);
    }
    if (!current()) return false;
    acceptResolumeSnapshot(snapshot);
    if (snapshot.armed || snapshot.arming || snapshot.disarming) { fail('Arena is still restoring its controls. Wait for LIVE to turn off before trying again.'); return false; }
    return true;
  };
  if (!on) {
    requestedLive = false; armedSignature = '';
    if (useResolumeTimeline.getState().live) log('info', 'resolume', 'LIVE OFF');
    useResolumeTimeline.setState({ live: false, busy: false });
    if (isNative()) { try { return await disarm(); } catch (e) { if (current()) fail((e as Error).message); return false; } }
    return true;
  }
  const s = useResolumeTimeline.getState();
  if (!s.status?.connected || !s.catalog || !E.songId || !E.A) { fail('Connect Arena and load an analysed song before switching LIVE on.'); return false; }
  useResolumeTimeline.setState({ busy: true, error: '' });
  try {
    requestedLive = false;
    if ((s.status.armed || s.status.arming || s.status.disarming) && !await disarm()) return false;
    if (!current()) return false;
    const built = compileActiveResolumeProgram();
    if (!built.program || built.issues.length) { fail(built.issues.join(' · ') || 'This song has no Resolume timeline.'); return false; }
    const installed = await invoke<ResolumeNativeSnapshot>('resolumeTimelineProgram', [built.program]);
    if (!current()) return false;
    acceptResolumeSnapshot(installed);
    // A rejected Program leaves the previous native program installed. Never arm it.
    if (installed.error || !installed.connected || installed.generation !== built.program.generation || installed.programReady === false) { fail(installed.error || 'Arena could not accept this timeline. Refresh the composition and try again.'); return false; }
    const transported = await invoke<ResolumeNativeSnapshot>('resolumeTimelineTransport', [resolumeTransportState()]);
    if (!current()) return false;
    if (transported.error) { acceptResolumeSnapshot(transported); fail(transported.error); return false; }
    requestedLive = true;
    let snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineArm', opts.adopt ? [true, true] : [true]);
    for (let i = 0; i < 100 && current() && !snapshot.armed && snapshot.arming && !snapshot.error; i++) { await new Promise(resolve => setTimeout(resolve, 50)); snapshot = await invoke<ResolumeNativeSnapshot>('resolumeTimelineSnapshot', [false]); }
    if (!current()) return false;
    acceptResolumeSnapshot(snapshot);
    if (!snapshot.armed) { requestedLive = false; await disarm(); fail(snapshot.error || 'Arena did not finish arming this timeline.'); }
    else {
      armedSignature = resolumeProgramSignature(built);
      const clips = built.program.placements.filter(p => p.kind === 'clip').length;
      log('info', 'resolume', `LIVE ON — ${clips} clip${clips === 1 ? '' : 's'}, ${built.program.placements.length - clips} effect window${built.program.placements.length - clips === 1 ? '' : 's'}, ${built.program.globals?.length ?? 0} song-wide lane${built.program.globals?.length === 1 ? '' : 's'}${opts.adopt ? ' — taken over as Arena plays them, nothing launched again' : ''}`);
    }
    return !!snapshot.armed;
  } catch (e) { if (current()) { requestedLive = false; fail((e as Error).message); } return false; }
  finally { if (current()) useResolumeTimeline.setState({ busy: false }); }
}

/**
 * BACKUP [0.43.0], a demotion's `resolume` step: LIVE reads off here — cause STANDBY — without a disarm. The host already
 * handed Arena over (no restore, no clip cleared: the computer now LIVE plays it on); a disarm from here would ask for
 * nothing more. Any LIVE ON still arming is dropped.
 */
export function standDownResolume(): boolean {
  ++liveRequest;
  const was = useResolumeTimeline.getState().live || requestedLive;
  requestedLive = false; armedSignature = '';
  useResolumeTimeline.setState({ live: false, busy: false });
  if (was) log('info', 'resolume', 'LIVE OFF — this computer is STANDBY; Arena plays on from the LIVE computer');
  return was;
}

interface EditSnapshot { timeline: ResolumeSongTimeline | undefined; tracks: KfTrack[]; groups: ParameterGroup[] }
function edit(label: string, apply: (timeline: ResolumeSongTimeline) => void): boolean {
  const id = E.songId;
  if (!id || !E.A) { fail('Load and analyse a song first.'); return false; }
  // an edit while LIVE stays LIVE: the runtime sends the new arrangement and the native scheduler takes it over
  const read = (): EditSnapshot => { const d = songDataFor(id); return { timeline: d.resolume, tracks: id === E.songId ? E.kfTracks : d.kfTracks, groups: id === E.songId ? E.paramGroups : d.paramGroups }; };
  let committed = false;
  const notify = () => { refreshKeyframes(); markProjectDirty('song'); scheduleSongRecordWrite(id); useResolumeTimeline.setState(s => ({ rev: s.rev + 1 })); };
  const restore = (saved: EditSnapshot) => {
    const d = allSongData().get(id);
    if (!d) throw new Error('The edited song is no longer available.');
    const v = copy(saved);
    d.resolume = v.timeline; d.kfTracks = v.tracks; d.paramGroups = v.groups;
    if (id === E.songId) { E.kfTracks = d.kfTracks; E.paramGroups = d.paramGroups; }
    if (committed) notify();
  };
  const previous = useProject.getState();
  const result = runUndoTransaction({ label, songIds: [id], capture: () => copy(read()), signature: () => JSON.stringify(read()), restore,
    apply: () => { const d = songDataFor(id); d.resolume = copy(d.resolume ?? emptyResolumeTimeline()); apply(d.resolume); } });
  if (result.changed) { committed = true; notify(); useResolumeTimeline.setState({ error: '' }); log('info', 'resolume', label); }
  else { if (useProject.getState().savedAt === previous.savedAt) useProject.setState({ dirty: previous.dirty, rev: previous.rev }); if (result.error) fail(result.error); }
  return result.changed;
}
const span = (start: number, end: number) => Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start && end <= (E.A?.dur ?? Infinity) + 1e-9;
const overlap = (start: number, end: number, other: ResolumeClipPlacement) => !other.muted && start < other.endSec - 1e-9 && end > other.startSec + 1e-9;
/**
 * Rows are free lanes: any clip on any row. Two things still cannot happen: two clips on top of each other in one row,
 * and two clips of the same Arena layer at the same time (Arena plays one clip per layer, whatever row it sits on).
 */
function clash(t: ResolumeSongTimeline, id: string | null, rowId: string, layerId: string, start: number, end: number): string {
  if (t.placements.some(x => x.id !== id && x.rowId === rowId && overlap(start, end, x))) return 'Two clips cannot overlap in one row.';
  const other = t.placements.find(x => x.id !== id && x.layerId === layerId && overlap(start, end, x));
  if (other) return `Arena plays one clip per layer — “${other.name}” is on the same Arena layer then.`;
  return '';
}
function dropBindings(t: ResolumeSongTimeline, scopes: Set<string>): void {
  const remove = t.bindings.filter(b => scopes.has(b.scopeId));
  t.bindings = t.bindings.filter(b => !scopes.has(b.scopeId));
  const remaining = new Set(t.bindings.flatMap(b => b.trackIds));
  // (a LOCKED KEYFRAMES group's lane stays [0.49.0]: only its binding goes)
  const tracks = new Set(remove.flatMap(b => b.trackIds).filter(id => !remaining.has(id) && !laneLocked(id)));
  E.kfTracks = E.kfTracks.filter(tr => !tracks.has(tr.id));
  E.paramGroups = E.paramGroups.filter(g => !g.components.some(c => tracks.has(c.scalarTrackId)));
  if (E.songId) { const d = songDataFor(E.songId); d.kfTracks = E.kfTracks; d.paramGroups = E.paramGroups; }
}
export function addRow(name = ''): string | null {
  const id = newParamId('rzrow');
  return edit('Resolume › add timeline row', t => { t.rows.push({ id, name: name.trim() || `Layer ${t.rows.length + 1}` }); }) ? id : null;
}
/** Move a row up or down the arrangement (rows are StruKture's own; Arena's layer order is unchanged). */
export function moveRow(rowId: string, toIndex: number): boolean {
  return edit('Resolume › reorder layers', t => {
    const from = t.rows.findIndex(r => r.id === rowId);
    if (from < 0) throw new Error('That row is gone.');
    const to = Math.max(0, Math.min(t.rows.length - 1, Math.round(toIndex)));
    if (to === from) return;
    const [row] = t.rows.splice(from, 1);
    t.rows.splice(to, 0, row);
  });
}
export function deleteRow(rowId: string): boolean {
  return edit('Resolume › delete timeline row', t => { const placements = t.placements.filter(p => p.rowId === rowId); dropBindings(t, new Set(placements.map(p => p.id))); t.placements = t.placements.filter(p => p.rowId !== rowId); t.rows = t.rows.filter(r => r.id !== rowId); });
}
export function assignRow(rowId: string, layerId: string): boolean {
  const layer = useResolumeTimeline.getState().catalog?.layers.find(l => l.id === layerId);
  if (layerId && !layer) return !!fail('That Arena layer is no longer available.');
  return edit('Resolume › assign Arena layer', t => {
    const row = t.rows.find(r => r.id === rowId);
    if (!row) throw new Error('Select a timeline row first.');
    if (t.rows.some(r => r.id !== rowId && layerId && r.layerId === layerId)) throw new Error('That Arena layer already belongs to another timeline row.');
    if (t.placements.some(p => p.rowId === rowId && p.layerId !== layerId)) throw new Error('Remove the row’s clips before assigning another Arena layer.');
    row.layerId = layerId || undefined; row.layerName = layer?.name;
  });
}
/**
 * The deck a song's arrangement belongs to: its clips' deck. Composition effects, layers and their parameters are the same on
 * every deck, so only placed clips tie a timeline to one; a timeline with no clips takes clips from whatever deck is selected.
 */
export function resolumeDeckConflict(t: ResolumeSongTimeline, catalog: ResolumeCatalog | null): string {
  if (!catalog || !t.placements.length || !t.deckId || t.deckId === catalog.deckId) return '';
  const saved = catalog.decks.find(d => d.id === t.deckId)?.name || 'another deck';
  return `This song’s clips are on Arena deck “${saved}” — select it in Arena, or delete those clips to use “${catalog.deckName || 'this deck'}”.`;
}
/** Drop a clip below the last layer: a new layer is made for it, in the same undo step. */
export function addClipOnNewLayer(clipId: string, startSec: number): string | null {
  return addClipPlacement(clipId, newParamId('rzrow'), startSec, undefined, true);
}
export function addClipPlacement(clipId: string, rowId: string, startSec: number, durationSec?: number, createRow = false): string | null {
  const catalog = useResolumeTimeline.getState().catalog, clip = catalog?.clips.find(c => c.id === clipId);
  if (!clip?.schedulable) return fail(clip?.unavailableReason ?? 'That Arena clip is no longer available.');
  const endSec = Math.min(E.A?.dur ?? Infinity, startSec + (durationSec ?? (clip.durationSec || 8)));
  if (!span(startSec, endSec)) return fail('Place the clip inside the song.');
  const id = newParamId('rzclip');
  const changed = edit(`Resolume › place ${clip.name}`, t => {
    let row = t.rows.find(r => r.id === rowId);
    if (!row && createRow) { row = { id: rowId, name: `Layer ${t.rows.length + 1}` }; t.rows.push(row); }
    if (!row) throw new Error('Add a layer first (+ LAYER), or drop the clip on the NEW LAYER strip.');
    const conflict = resolumeDeckConflict(t, catalog!);
    if (conflict) throw new Error(conflict);
    const why = clash(t, null, rowId, clip.layerId, startSec, endSec);
    if (why) throw new Error(why);
    t.deckId = catalog!.deckId;
    t.placements.push({ id, rowId, clipId, layerId: clip.layerId, columnId: clip.columnId, deckId: catalog!.deckId, name: clip.name, layerName: clip.layerName, columnName: clip.columnName, layerIndex: clip.layerIndex, columnIndex: clip.columnIndex, startSec, endSec, sourceInSec: 0, loop: false });
  });
  if (changed) setResolumeTimelineSelection({ selectedPlacementId: id, selectedRowId: rowId, selectedClipId: clip.id, selectedLayerId: clip.layerId, selectedWindowId: null });
  return changed ? id : null;
}
function shiftOwnedKeys(t: ResolumeSongTimeline, scopeId: string, delta: number): void {
  if (!E.A || !delta) return;
  const ids = new Set(t.bindings.filter(b => b.scopeId === scopeId).flatMap(b => b.trackIds));
  const toSec = makeBeatToSeconds(E.A), toBeat = makeSecondsToBeat(E.A);
  for (const track of E.kfTracks) if (ids.has(track.id)) for (const key of track.keys) key[0] = toBeat(toSec(key[0]) + delta);
}
export function moveClipPlacement(id: string, startSec: number, rowId?: string): boolean {
  const existing = getTimeline().placements.find(p => p.id === id);
  if (!existing) return false;
  return edit('Resolume › move clip', t => {
    const p = t.placements.find(x => x.id === id)!;
    const endSec = startSec + p.endSec - p.startSec, dest = t.rows.find(r => r.id === (rowId ?? p.rowId));
    if (!span(startSec, endSec) || !dest) throw new Error('Move the clip inside a timeline row and the song.');
    const why = clash(t, id, dest.id, p.layerId, startSec, endSec);
    if (why) throw new Error(why);
    shiftOwnedKeys(t, p.id, startSec - p.startSec); p.startSec = startSec; p.endSec = endSec; p.rowId = dest.id;
  });
}
export function resizeClipPlacement(id: string, startSec: number, endSec: number): boolean {
  return edit('Resolume › trim clip', t => {
    const p = t.placements.find(x => x.id === id);
    if (!p || !span(startSec, endSec)) throw new Error('Trim the clip inside the song.');
    // a positioned clip cannot start before its media does: the left edge stops at source 0
    const clip = useResolumeTimeline.getState().catalog?.clips.find(c => c.id === p.clipId);
    if (!clip?.trigger && p.sourceInSec + startSec - p.startSec < -1e-9) startSec = p.startSec - p.sourceInSec;
    const why = clash(t, id, p.rowId, p.layerId, startSec, endSec);
    if (why) throw new Error(why);
    // Trimming preserves automation and the visible source frame at the new left edge.
    p.sourceInSec = Math.max(0, p.sourceInSec + startSec - p.startSec); p.startSec = startSec; p.endSec = endSec;
  });
}
export function updateClipPlacement(id: string, patch: Partial<Pick<ResolumeClipPlacement, 'sourceInSec' | 'loop' | 'muted'>>): boolean {
  return edit('Resolume › update clip', t => {
    const p = t.placements.find(x => x.id === id); if (!p) throw new Error('That clip placement is gone.');
    if (patch.sourceInSec !== undefined && (!Number.isFinite(patch.sourceInSec) || patch.sourceInSec < 0)) throw new Error('Source in must be a nonnegative second.');
    if (patch.muted === false) { const why = clash(t, id, p.rowId, p.layerId, p.startSec, p.endSec); if (why) throw new Error(`Unmuting would clash: ${why}`); }
    Object.assign(p, patch);
  });
}
export function removeClipPlacement(id: string): boolean { return edit('Resolume › remove clip', t => { dropBindings(t, new Set([id])); t.placements = t.placements.filter(p => p.id !== id); }); }
export function duplicateClipPlacement(id: string, startSec?: number): string | null {
  const original = getTimeline().placements.find(p => p.id === id); if (!original) return null;
  const newId = newParamId('rzclip'), start = startSec ?? original.endSec, end = start + original.endSec - original.startSec;
  const changed = edit('Resolume › duplicate clip', t => {
    if (!span(start, end) || clash(t, null, original.rowId, original.layerId, start, end)) throw new Error('The duplicate needs an empty span inside the song.');
    const laneMap = new Map<string, string>(), groupMap = new Map<string, string>();
    const bindings = t.bindings.filter(b => b.scopeId === id);
    for (const b of bindings) for (const trackId of b.trackIds) if (!laneMap.has(trackId)) {
      const track = E.kfTracks.find(tr => tr.id === trackId); if (!track) throw new Error('A bound keyframe lane is missing.');
      const newTrack = copy(track); newTrack.id = newParamId('kt'); newTrack.name = `${track.name} copy`; newTrack.addr = ''; laneMap.set(trackId, newTrack.id); E.kfTracks.push(newTrack);
    }
    for (const b of bindings) if (!groupMap.has(b.groupId)) {
      const group = E.paramGroups.find(g => g.id === b.groupId); if (!group) throw new Error('A bound parameter group is missing.');
      const g = copy(group); g.id = newParamId('pg'); g.label = `${g.label} copy`; g.components = g.components.map(c => ({ ...c, id: newParamId('pc'), scalarTrackId: laneMap.get(c.scalarTrackId)! })); groupMap.set(b.groupId, g.id); E.paramGroups.push(g);
    }
    t.bindings.push(...bindings.map(b => ({ ...copy(b), id: newParamId('rzbind'), scopeId: newId, groupId: groupMap.get(b.groupId)!, trackIds: b.trackIds.map(x => laneMap.get(x)!) })));
    t.placements.push({ ...copy(original), id: newId, startSec: start, endSec: end });
    shiftOwnedKeys(t, newId, start - original.startSec);
  });
  if (changed) setResolumeTimelineSelection({ selectedPlacementId: newId });
  return changed ? newId : null;
}
export function addEffectWindow(effectId: string, startSec: number, durationSec = 4): string | null {
  const effect = useResolumeTimeline.getState().catalog?.effects.find(e => e.id === effectId);
  if (effect?.ownerKind !== 'composition' || !effect.bypassParameterId) return fail('Only an existing composition effect with a bypass control can have a window.');
  // one switch, one owner: a BYPASS lane in KEYFRAMES and windows here would fight over it
  if (bypassKeyed(effect.id)) return fail(`${effect.name}'s BYPASS is a lane in KEYFRAMES — delete that lane to switch it with windows here instead.`);
  const endSec = Math.min(E.A?.dur ?? Infinity, startSec + durationSec), id = newParamId('rzfx');
  if (!span(startSec, endSec)) return fail('Place the effect window inside the song.');
  const changed = edit(`Resolume › window ${effect.name}`, t => { t.effectWindows.push({ id, effectId, name: effect.name, startSec, endSec }); });
  if (changed) setResolumeTimelineSelection({ selectedWindowId: id, selectedEffectId: effectId, selectedPlacementId: null });
  return changed ? id : null;
}
export function moveEffectWindow(id: string, startSec: number): boolean { const w = getTimeline().effectWindows.find(x => x.id === id); return w ? resizeEffectWindow(id, startSec, startSec + w.endSec - w.startSec) : false; }
export function resizeEffectWindow(id: string, startSec: number, endSec: number): boolean { return edit('Resolume › edit effect window', t => { const w = t.effectWindows.find(x => x.id === id); if (!w || !span(startSec, endSec)) throw new Error('Place the effect window inside the song.'); w.startSec = startSec; w.endSec = endSec; }); }
export function updateEffectWindow(id: string, patch: Partial<Pick<ResolumeEffectWindow, 'muted'>>): boolean { return edit('Resolume › update effect window', t => { const w = t.effectWindows.find(x => x.id === id); if (!w) throw new Error('That effect window is gone.'); Object.assign(w, patch); }); }
export function removeEffectWindow(id: string): boolean { return edit('Resolume › remove effect window', t => { t.effectWindows = t.effectWindows.filter(w => w.id !== id); }); }
export function duplicateEffectWindow(id: string, startSec?: number): string | null { const w = getTimeline().effectWindows.find(x => x.id === id); if (!w) return null; return addEffectWindow(w.effectId, startSec ?? w.endSec, w.endSec - w.startSec); }

/**
 * Controls the timeline itself drives: a clip's transport, and the BYPASS of a composition effect that has
 * windows on the timeline. Every other BYPASS can be keyed in KEYFRAMES as an ON / OFF lane.
 */
export function reservedResolumeParameter(p: ResolumeParameter, catalog: ResolumeCatalog, timeline: ResolumeSongTimeline = getTimeline()): boolean {
  return !!reservedResolumeReason(p, catalog, timeline);
}

/** Why the timeline owns `p` (shown in RESOLUME BROWSER), or '' when it can be transferred. */
export function reservedResolumeReason(p: ResolumeParameter, catalog: ResolumeCatalog, timeline: ResolumeSongTimeline = getTimeline()): string {
  if (p.owner.kind === 'clip' && (p.propertyPath === 'transporttype' || p.propertyPath.startsWith('transport/'))) return 'The timeline owns this clip playback control.';
  const effect = catalog.effects.find(e => e.ownerKind === 'composition' && e.bypassParameterId === p.id);
  if (effect && timeline.effectWindows.some(w => w.effectId === effect.id)) return `${effect.name} has windows on RESOLUME TIMELINE, which switch its BYPASS — remove them to key BYPASS in KEYFRAMES instead.`;
  return '';
}

/** The effect's BYPASS is a lane in KEYFRAMES (on the active song). */
function bypassKeyed(effectId: string): boolean {
  return getTimeline().bindings.some(b => b.owner.kind === 'effect' && b.owner.id === effectId && b.propertyPath === 'bypassed' && b.trackIds.some(id => E.kfTracks.some(t => t.id === id)));
}
function parameterScope(p: ResolumeParameter, catalog: ResolumeCatalog, placementId?: string): string | null {
  const effect = p.owner.kind === 'effect' ? catalog.effects.find(e => e.id === p.owner.id) : null;
  const clipId = p.owner.kind === 'clip' ? p.owner.id : effect?.ownerKind === 'clip' ? effect.ownerId : null;
  if (clipId) {
    const placement = getTimeline().placements.find(x => x.id === (placementId ?? useResolumeTimeline.getState().selectedPlacementId));
    return placement?.clipId === clipId ? placement.id : null;
  }
  return `${p.owner.kind}:${p.owner.id}`;
}
function createSpec(p: ResolumeParameter, label: string): NewParameter {
  const multiplier = p.valueType === 'ParamRange' ? p.displayMultiplier ?? 1 : 1;
  const range: [number, number] = p.valueType === 'ParamChoice' ? [0, Math.max(1, (p.options?.length ?? 1) - 1)] : [(p.min ?? 0) * multiplier, (p.max ?? 1) * multiplier];
  const n = p.valueType === 'ParamChoice' ? Math.max(0, p.options?.findIndex(o => o === p.value) ?? 0) : p.valueType === 'ParamBoolean' ? (p.value ? 1 : 0) : typeof p.value === 'number' ? p.value * multiplier : 0;
  if (p.valueType === 'ParamColor') {
    const hex = String(p.value).slice(1).padEnd(8, 'f');
    return { label, kind: 'color', linkKeyEdits: true, components: ['R', 'G', 'B', 'A'].map((channel, i) => ({ label: channel, units: '', authoredRange: [0, 1], constantValue: parseInt(hex.slice(i * 2, i * 2 + 2), 16) / 255 })) };
  }
  return { label, kind: 'float', components: [{ label: '', units: p.units ?? '', authoredRange: range, constantValue: Math.max(0, Math.min(1, (n - range[0]) / (range[1] - range[0]))) }] };
}
function focusKeyframes(trackId: string): void {
  const app = useApp.getState(); app.setKfSel(trackId);
  // addPanel is idempotent for an already docked panel; it also raises an existing float.
  app.addPanel('keyframes', Math.max(800, typeof window !== 'undefined' ? window.innerWidth : 1200), Math.max(500, typeof window !== 'undefined' ? window.innerHeight : 800));
  refreshKeyframes();
}
export async function transferParameterToKeyframes(parameterId: string, placementId?: string, labelOverride?: string, source?: ResolumeParameter): Promise<string | null> {
  const songId = E.songId, request = connectionRequest;
  let catalog = useResolumeTimeline.getState().catalog, p = catalog?.parameters.find(x => x.id === parameterId);
  if (!catalog || !p || !E.songId || !E.A) return fail('Connect Arena and select a song and parameter first.');
  const reserved = reservedResolumeReason(p, catalog);
  if (reserved) return fail(reserved);
  const staticSource = await inspectResolumeParameterPhase(parameterId);
  if (songId !== E.songId || request !== connectionRequest) return null;
  if (!staticSource) {
    // a parameter linked to a dashboard dial follows the dial: key the dial (Arena moves everything linked to it)
    const linked = useResolumeTimeline.getState().catalog?.parameters.find(x => x.id === parameterId);
    if (linked?.dashboardDialId && linked.dashboardDialId !== parameterId) {
      const now = useResolumeTimeline.getState().catalog!;
      return transferParameterToKeyframes(linked.dashboardDialId, placementId, resolumeLaneName(linked, now), linked);
    }
    return fail('Set the parameter phase source to Static in Arena before transferring it.');
  }
  try {
    const state = useResolumeTimeline.getState();
    const response = await invoke<{ status?: number; body?: string }>('httpRequest', [{ method: 'GET', url: `http://${state.host}:${state.port}/api/v1/parameter/by-id/${encodeURIComponent(parameterId)}`, timeoutMs: 5000 }]);
    if (songId !== E.songId || request !== connectionRequest) return null;
    const raw: unknown = response.status === 200 ? JSON.parse(response.body ?? '') : null;
    if (!resolumeObject(raw) || String(raw.id) !== parameterId || !(typeof raw.value === 'string' || typeof raw.value === 'boolean' || typeof raw.value === 'number' && Number.isFinite(raw.value))) return fail('That Arena parameter is no longer available. Refresh the composition.');
    parameterUpdates[parameterId] = raw;
    const refreshed = readResolumeCatalog(composition, phases, parameterUpdates, dials);
    // Engine-only callers can inject a catalog without retaining the native composition JSON.
    const previous = useResolumeTimeline.getState().catalog;
    const fallback = previous ? { ...previous, parameters: previous.parameters.map(parameter => parameter.id !== parameterId ? parameter : {
      ...parameter, value: raw.value as ResolumeParameter['value'], valueType: typeof raw.valuetype === 'string' ? raw.valuetype : parameter.valueType,
      min: typeof raw.min === 'number' ? raw.min : parameter.min, max: typeof raw.max === 'number' ? raw.max : parameter.max,
    }) } : null;
    useResolumeTimeline.setState(st => ({ catalog: refreshed ?? fallback, rev: st.rev + 1 }));
  } catch (e) { if (songId !== E.songId || request !== connectionRequest) return null; return fail((e as Error).message); }
  catalog = useResolumeTimeline.getState().catalog;
  p = catalog?.parameters.find(x => x.id === parameterId);
  if (!catalog || !p) return fail('That Arena parameter is no longer available. Refresh the composition.');
  if (!p.supported) return fail(p.unavailableReason ?? 'This parameter cannot be transferred.');
  const scopeId = parameterScope(p, catalog, placementId);
  if (!scopeId) return fail('Select a placement of this clip in Resolume Timeline first.');
  const existing = getTimeline().bindings.find(b => b.scopeId === scopeId && b.owner.kind === p!.owner.kind && b.owner.id === p!.owner.id && b.propertyPath === p!.propertyPath);
  if (existing && existing.trackIds.every(id => E.kfTracks.some(t => t.id === id))) { focusKeyframes(existing.trackIds[0]); return existing.trackIds[0]; }
  let trackId: string | null = null;
  const laneName = labelOverride || resolumeLaneName(p, catalog);
  // the parameter the lane is for (the dial's when it keys one), and its effect's name to find it again
  const wanted = source ?? p;
  const ownerName = wanted.owner.kind === 'effect' ? catalog.effects.find(e => e.id === wanted.owner.id)?.name : undefined;
  const changed = edit(`Resolume › transfer ${laneName} to KEYFRAMES`, t => {
    const names = new Set(E.kfTracks.map(tr => tr.name.trim().toLowerCase()));
    const base = laneName;
    let label = base, seq = 2;
    while (names.has(label.toLowerCase()) || names.has(`${label} R`.toLowerCase())) label = `${base} ${seq++}`;
    const created = createParameters([createSpec(p!, label)], { undo: false }).created[0];
    if (!created) throw new Error('The parameter lanes could not be created.');
    if (p!.valueType === 'ParamChoice' || p!.valueType === 'ParamBoolean') for (const c of created.components) { const track = E.kfTracks.find(tr => tr.id === c.scalarTrackId); if (track) track.smooth = false; }
    if (p!.valueType === 'ParamColor') created.colorSemantics = { space: 'sRGB', alpha: 'straight' };
    const binding: ResolumeTimelineBinding = { id: existing?.id ?? newParamId('rzbind'), scopeId, owner: { ...p!.owner }, propertyPath: p!.propertyPath, label: base, valueType: p!.valueType, min: p!.min, max: p!.max, options: p!.options ? [...p!.options] : undefined, groupId: created.id, trackIds: created.components.map(c => c.scalarTrackId), staticGuard: true,
      ...(source ? { source: { owner: { ...source.owner }, propertyPath: source.propertyPath } } : {}), ...(ownerName ? { ownerName } : {}) };
    t.bindings = t.bindings.filter(b => b.id !== existing?.id); t.bindings.push(binding);
    trackId = created.components[0].scalarTrackId;
  });
  if (changed && trackId) focusKeyframes(trackId);
  return changed ? trackId : null;
}

/** The effect a binding's parameter belongs to, by name, when Arena gave it a new id (a re-added effect): exactly one match on the same owner. */
function sameEffectParameter(catalog: ResolumeCatalog, wanted: { owner: ResolumeOwner; propertyPath: string }, b: ResolumeTimelineBinding, timeline: ResolumeSongTimeline): ResolumeParameter | undefined {
  if (wanted.owner.kind !== 'effect' || catalog.effects.some(e => e.id === wanted.owner.id)) return undefined;
  // older lanes carry the effect's name only in their label: "<composition> › <effect> › params › <parameter>"
  const parts = b.label.split(' › ');
  const name = b.ownerName ?? parts[parts.length - wanted.propertyPath.split('/').length - 1];
  if (!name) return undefined;
  const placement = timeline.placements.find(x => x.id === b.scopeId);
  const found = catalog.effects
    .filter(e => e.name === name && (placement ? e.ownerKind === 'clip' && e.ownerId === placement.clipId : e.ownerKind !== 'clip'))
    .map(e => catalog.parameters.find(q => q.owner.kind === 'effect' && q.owner.id === e.id && q.propertyPath === wanted.propertyPath))
    .filter((q): q is ResolumeParameter => !!q);
  return found.length === 1 ? found[0] : undefined;
}
/** Give a binding's lanes (and their group) the new name, unless they were renamed by hand. */
function renameBoundLanes(b: ResolumeTimelineBinding, name: string): void {
  if (b.trackIds.some(laneLocked)) return;                       // a LOCKED KEYFRAMES group's lanes keep their names [0.49.0]
  const group = E.paramGroups.find(g => g.id === b.groupId);
  const old = group?.label ?? b.label;
  if (!(old === b.label || old.startsWith(`${b.label} `)) || old === name) return;
  const own = new Set(b.trackIds);
  const others = new Set(E.kfTracks.filter(t => !own.has(t.id)).map(t => t.name.trim().toLowerCase()));
  let label = name + old.slice(b.label.length), seq = 2;
  while (others.has(label.toLowerCase())) label = `${name} ${seq++}`;
  if (group) group.label = label;
  for (const t of E.kfTracks) if (own.has(t.id) && t.name.startsWith(old)) t.name = label + t.name.slice(old.length);
}
/**
 * After CONNECT or a refresh, every bound lane finds its Arena parameter again: one now linked to a dashboard dial is keyed
 * through the dial (Arena moves everything linked to it) — and keys the parameter again once that link is gone; an effect
 * Arena gave a new id is found by its name on the same owner. Lanes keep their keys and are named effect › parameter.
 * One undo step and a LOG line for each lane that changed. Never on a STANDBY computer (BACKUP [0.43.0]): it connects to
 * Arena read-only — the show's lanes are the LIVE computer's to relink, and come here with its copy.
 */
export function relinkResolumeBindings(): number {
  const catalog = useResolumeTimeline.getState().catalog;
  if (!catalog || !E.songId || !E.A || isStandbyNow()) return 0;
  const timeline = getTimeline();
  const target = (b: Pick<ResolumeTimelineBinding, 'scopeId' | 'owner' | 'propertyPath'>) => `${b.scopeId}|${b.owner.kind}:${b.owner.id}|${b.propertyPath}`;
  const taken = new Set(timeline.bindings.map(target));
  const plans: { id: string; next: ResolumeTimelineBinding; note: string }[] = [];
  for (const b of timeline.bindings) {
    const wanted = b.source ?? { owner: b.owner, propertyPath: b.propertyPath };
    const p = parameterForBinding(catalog, wanted.owner, wanted.propertyPath) ?? sameEffectParameter(catalog, wanted, b, timeline);
    if (!p) continue;
    // not answered yet, or no answer: whether it follows a dial is not known, so the lane stays where it is
    if (!p.static && !p.dashboardDialId && ['', 'unknown', 'dashboard'].includes(phases[p.id] ?? '')) continue;
    const dial = !p.static && p.dashboardDialId ? catalog.parameters.find(x => x.id === p.dashboardDialId) : undefined;
    const keyed = dial?.supported && dial.valueType === p.valueType ? dial : p;
    const scopeId = parameterScope(keyed, catalog, timeline.placements.some(x => x.id === b.scopeId) ? b.scopeId : undefined);
    if (!scopeId) continue;
    const name = resolumeLaneName(p, catalog);
    const ownerName = p.owner.kind === 'effect' ? catalog.effects.find(e => e.id === p.owner.id)?.name : undefined;
    const next: ResolumeTimelineBinding = { ...b, scopeId, owner: { ...keyed.owner }, propertyPath: keyed.propertyPath, label: name, valueType: keyed.valueType, min: keyed.min, max: keyed.max,
      options: keyed.options ? [...keyed.options] : undefined, source: keyed === p ? undefined : { owner: { ...p.owner }, propertyPath: p.propertyPath }, ownerName };
    const moved = target(next) !== target(b);
    if (!moved && b.label === name && JSON.stringify(b.source ?? null) === JSON.stringify(next.source ?? null) && b.ownerName === ownerName) continue;
    // another lane already keys that control
    if (moved && taken.has(target(next))) continue;
    if (moved) { taken.delete(target(b)); taken.add(target(next)); }
    const note = !moved ? `${b.label} → ${name}`
      : keyed !== p ? `${name} keys ${p.dashboardDial ?? keyed.label} — the dashboard dial it follows in Arena`
        : b.source ? `${name} keys its parameter again — it no longer follows a dashboard dial`
          : `${name} found again on Arena's ${ownerName ?? 'effect'}`;
    plans.push({ id: b.id, next, note });
  }
  if (!plans.length) return 0;
  const changed = edit(`Resolume › relink ${plans.length} lane${plans.length === 1 ? '' : 's'}`, t => {
    for (const { id, next } of plans) {
      const i = t.bindings.findIndex(x => x.id === id);
      if (i < 0) continue;
      renameBoundLanes(t.bindings[i], next.label);
      t.bindings[i] = JSON.parse(JSON.stringify(next)) as ResolumeTimelineBinding;
    }
  });
  if (changed) for (const { note } of plans) log('info', 'resolume', note);
  return changed ? plans.length : 0;
}

/** Tests can supply the same catalog a native snapshot would resolve, without connecting Arena. */
export function setResolumeCatalogForTesting(catalog: ResolumeCatalog | null): void { useResolumeTimeline.setState({ catalog, error: '', live: false, rev: useResolumeTimeline.getState().rev + 1 }); }
