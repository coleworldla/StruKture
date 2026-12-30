/**
 * BACKUP STRUKTURE [0.43.0] — the project's steps factored out of loadProject and serializeProject (§2.6): one song's
 * work, one song's Notch profiles, the project-wide keys and the set list, each applied in place, and each serialised
 * on its own. loadProject runs the same apply helpers for its own steps 3 and 4 and serializeProject the same builders,
 * so a show opened from its file and one applied partition by partition are one code path; a STANDBY takes the LIVE
 * computer's changes this way while it plays (no project reload, no undo; the caller runs them inside suppressDirty).
 *
 * In place means: a song's decoded audio, its analysis, its spectrogram and its stems' decoded buffers stay (only
 * allSongData().clear() in loadProject's reset drops them); the active song's E arrays are re-pointed at the new ones,
 * and its analysis takes a changed tempo map or structure as an activation would. Never relinkSongRecord or
 * rekeySongRecord: the LIVE computer's ids are the show's.
 */
import { E, dropSongData, songDataFor, type Band } from './state';
import { sanitizeGroups } from './parameterGroups';
import { sanitizeKfGroups } from './kfGroups';
import { applyTempoMap, fitTempoMap, validateTempoMap, type TempoRange } from './tempoMap';
import { lyricsTimed } from './lyricsTypes';
import { stemsMeta } from './library';
import { djLinkOf } from './deckMatch';
import { sanitizeResolumeTimeline } from './resolumeTimelineTypes';
import { sanitizeUnrealRecord } from './unrealBridge';
import { sanitizeDisguiseRecord } from './disguiseBridge';
import { sanitizeTdRecord } from './tdBridge';
import { sanitizeAbletonOrigin } from './abletonOrigin';
import { isLegacyDefaultDmxRoute, routeArgType, setMappings, useRouting, type Mapping } from './routing';
import { validateRouteResponse } from './routeResponse';
import { validateRouteGate } from './routeGate';
import { validateRouteInts } from './routeInts';
import { setEngines, useTimecode, type TcEngine } from './timecode';
import { useCurvePresets, type CurvePreset } from './curves';
import { emptyReuseLibrary, getReuseLibrary, setProjectReuseLibrary } from './reuseLibraryStore';
import { validateReuseLibrary, validateSongReuse } from './reuseValidation';
import { DEFAULT_MIDI_CHANS, setMidiChans, useMidi, type MidiChan } from './midi';
import { setRtGains, useRealtime } from './realtime';
import { setMoods, useMoods, type Mood } from './moods';
import { fillerAnalysis, normalizeFillerSpec } from './fillers';
import { remapSongIds } from './songIdRemap';
import { PROJECT_SCHEMA, projectName, type ProjectSong } from './project';
import { applyOverlay, type MachineOverlay } from './backupOverlay';
import { notchKey, PROJECT_WIDE_KEYS, songIdOfKey, songKey, type MetaPart, type NotchPart, type PartKey, type SetlistPart, type SongPart } from './backupPartitions';
import { mergeSavedSettings, useSettings, type Settings } from '@/settings/settings';
import { useApp, type Song } from '@/store/app';
import { clearLogOnce, log, logOnce } from '@/log/log';

export interface ApplyOpts {
  overlay?: MachineOverlay | null;
  /** this computer's audio and stem paths for a song (§2.9) */
  relocate?: (s: ProjectSong) => ProjectSong;
  keepMachinePath?: (songId: string, presetId: string, main: string) => string;
  keepLayouts?: boolean;
  /** loadProject: a stored id → its final id (routes and transport values follow, songIdRemap) */
  remap?: ReadonlyMap<string, string>;
  /**
   * loadProject: applySongWork leaves the set-list entry as its step 2 made it from the file's own entry (two entries of
   * a damaged file under one stored id each keep theirs, as in 0.42.0)
   */
  keepEntry?: boolean;
  /** applySetlist: a new song's audio is on this computer (else it is listed without audio until the copy brings it) */
  audioHere?: (songId: string) => boolean;
}

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
export const stripBand = (b: Band): Band => ({ id: b.id, name: b.name, lo: b.lo, hi: b.hi, thr: b.thr, smooth: b.smooth, color: b.color });

// ---------- serialising (serializeProject and the partitions build them the same way) ----------

/** A set song's project entry, as the file holds it. */
export function projectSongOf(s: Song): ProjectSong {
  const d = songDataFor(s.id);
  // a FILLER [0.58.0] has no sections of its own (its LOOP is made from its bars), only its filler block
  const secs = s.filler ? undefined : d.sections ?? d.analysis?.sections;
  return {
    id: s.id, title: s.name, audio: { path: s.source, durationSec: s.dur }, tcOffset: s.tcOffset, bpm: s.bpm,
    channel: s.channel === 'left' || s.channel === 'right' ? s.channel : undefined,
    fingerprint: s.fingerprint ? { ...s.fingerprint } : undefined,
    sections: secs ? clone(secs) : undefined, sectionsEdited: !!d.sectionsEdited, stems: stemsMeta(d.stems),
    lyrics: d.lyrics ? clone(d.lyrics) : undefined,
    ...(!d.lyrics && d.lyricsRemovedAt ? { lyricsRemovedAt: d.lyricsRemovedAt } : {}),
    dj: s.dj ? clone(s.dj) : undefined,
    tempoMap: d.tempoMap ? clone(d.tempoMap) : undefined,
    reuse: d.reuse ? clone(d.reuse) : undefined,
    resolume: d.resolume ? clone(d.resolume) : undefined,
    unreal: d.unreal ? clone(d.unreal) : undefined,
    blender: d.blender ? clone(d.blender) : undefined,
    disguise: d.disguise ? clone(d.disguise) : undefined,
    touchdesigner: d.touchdesigner ? clone(d.touchdesigner) : undefined,
    ableton: d.ableton ? clone(d.ableton) : undefined,
    ...(s.filler ? { filler: clone(s.filler) } : {}),
  };
}

/** A song's arrays (each item a copy, no songId); the Notch profiles only when asked (they are a partition of their own). */
export function songWorkOf(id: string, withNotch = false): Omit<SongPart, 'song'> & { notchProfiles?: NotchPart['notchProfiles'] } {
  const d = songDataFor(id);
  return {
    notes: d.notes.map((n) => clone(n)),
    keyframeTracks: d.kfTracks.map((t) => clone(t)),
    cues: d.cues.map((c) => clone(c)),
    parameterGroups: (d.paramGroups || []).map((g) => clone(g)),
    ...(withNotch ? { notchProfiles: (d.notchProfiles || []).map((n) => clone(n)) } : {}),
    lightactPresets: (d.lightactPresets || []).map((x) => clone(x)),
    // [0.49.0] only when the song has groups (a song without any writes exactly what 0.48 wrote), last — as cutPartitions adds it
    ...(d.kfGroups?.length ? { keyframeGroups: d.kfGroups.map((g) => clone(g)) } : {}),
  };
}

/** A project-wide key's value, as the file holds it. */
export function projectWideOf(k: PartKey): unknown {
  switch (k) {
    case 'lanes': return clone(E.lanes);
    case 'laneCfg': return clone(E.laneCfg);
    // argType is written out for every route ('f' unless the row says INT), so the file says what each route sends
    case 'mappings': return clone(useRouting.getState().mappings).map((m) => ({ ...m, argType: routeArgType(m) }));
    case 'bands': return E.bands.map(stripBand);
    case 'timecode': return { engines: clone(useTimecode.getState().engines) };
    case 'curvePresets': return clone(useCurvePresets.getState().presets);   // every ★ CURVE LAB shows: the device's and the project's own
    case 'reuseLibrary': return clone(getReuseLibrary('project'));
    case 'settings': return clone(useSettings.getState().set);
    case 'midiChans': return clone(useMidi.getState().chans);
    case 'rtGains': return clone(useRealtime.getState().gains);
    case 'moods': return clone(useMoods.getState().moods);
    default: return undefined;
  }
}

/**
 * Serialise only the partitions asked for: a key edit never clones the whole Notch profiles (3.6 MB on the live show),
 * a song's edit only that song's arrays. A song key of a song not in the set is left out.
 */
export function serializePartitions(only: ReadonlySet<PartKey>): Map<PartKey, unknown> {
  const out = new Map<PartKey, unknown>();
  const songs = useApp.getState().songs;
  const byId = new Map(songs.map((s) => [s.id, s]));
  for (const k of only) {
    if (k === 'meta') out.set(k, { name: projectName(), smpteRate: useSettings.getState().set.fps, schema: PROJECT_SCHEMA } satisfies MetaPart);
    else if (k === 'setlist') out.set(k, { songs: songs.map((s) => ({ id: s.id, sha256: s.fingerprint?.sha256 ?? '', size: s.fingerprint?.size ?? 0, durationSec: s.dur ?? 0, title: s.name, ...(s.filler ? { filler: true } : {}) })) } satisfies SetlistPart);
    else if ((PROJECT_WIDE_KEYS as readonly string[]).includes(k)) out.set(k, projectWideOf(k));
    else {
      const id = songIdOfKey(k);
      const s = id ? byId.get(id) : undefined;
      if (!s) continue;
      if (k === songKey(s.id)) out.set(k, { song: projectSongOf(s), ...songWorkOf(s.id) } satisfies SongPart);
      else if (k === notchKey(s.id)) out.set(k, { notchProfiles: (songDataFor(s.id).notchProfiles || []).map((n) => clone(n)) } satisfies NotchPart);
    }
  }
  return out;
}

// ---------- applying ----------

/** The grid a tempo map gives an analysis (applyTempoMap), or its own detected grid back when the map is gone. */
function syncGrid(A: NonNullable<ReturnType<typeof songDataFor>['analysis']>, songMap: TempoRange[] | undefined): boolean {
  const before = JSON.stringify(A.tempoMap ?? null);
  const map = fitTempoMap(songMap, A.dur);
  if (map) applyTempoMap(A, map);
  else if (A.tempoMap) {
    delete A.tempoMap;
    if (A.baseGrid) { A.beats = [...A.baseGrid.beats]; A.downbeats = [...A.baseGrid.downbeats]; A.totalBeats = A.baseGrid.totalBeats; }
  }
  return JSON.stringify(A.tempoMap ?? null) !== before;
}

const sameStemFiles = (a: { files?: Record<string, { path: string }> } | undefined, b: { files?: Record<string, { path: string }> } | undefined) =>
  JSON.stringify(Object.entries(a?.files ?? {}).map(([k, f]) => [k, f.path]).sort()) === JSON.stringify(Object.entries(b?.files ?? {}).map(([k, f]) => [k, f.path]).sort());

/**
 * loadProject's step 3 for one song (project.ts), WITHOUT allSongData().clear(): its notes, keyframe lanes, parameters,
 * LightAct presets (each preset's .la through keepMachinePath), reuse, Resolume, Unreal and Blender records, cues, tempo map,
 * structure, stems and lyrics become the partition's; `seeded`. Its decoded audio, analysis, spectrogram and the stems'
 * buffers stay (the stems' too when they are the same files). The set-list entry takes the partition's title, TC offset,
 * channel, BPM, length and deck link — its audio path only through `relocate` (this computer's); not with `keepEntry`
 * (loadProject: its step 2 made the entries from the file's own). The active song's E arrays are re-pointed, and its
 * analysis follows a changed tempo map or structure. A tempo map that is none throws before anything changed; its
 * changes past the song's end are left out, with a LOG line [0.64.0]. No undo, no dirty mark (the caller runs it in
 * suppressDirty), no bump.
 */
export function applySongWork(songId: string, p: SongPart, o: ApplyOpts = {}): void {
  const s = o.relocate ? o.relocate(p.song) : p.song;
  const wholeMap = s.tempoMap ? validateTempoMap(s.tempoMap, Infinity) : undefined;
  // (length 0: a song never decoded — not known)
  const tempoMap = fitTempoMap(wholeMap, s.audio?.durationSec || Infinity);
  const reuse = s.reuse ? validateSongReuse(s.reuse) : null;
  if (reuse && !reuse.ok) throw new Error(`Invalid reuse work for ${s.title}: ${reuse.error}`);
  const past = (wholeMap?.length ?? 0) - (tempoMap?.length ?? 0), pastKey = `tempo-past-end:${songId}`;
  if (!past || o.keepEntry) clearLogOnce(pastKey);
  if (past) logOnce('warn', 'project', pastKey, `"${s.title}" · ${past} tempo change${past === 1 ? '' : 's'} past the song's end left out — check TEMPO`);
  const d = songDataFor(songId);
  d.notes = clone(p.notes ?? []);
  d.kfTracks = clone(p.keyframeTracks ?? []);
  // schema 4; absent in older files: every lane then stays the plain scalar track it was
  d.paramGroups = sanitizeGroups(clone(p.parameterGroups ?? []), d.kfTracks);
  // schema 10 [0.49.0]; absent in older files: every lane at the top level (a lane naming a group that is not there too)
  d.kfGroups = sanitizeKfGroups(clone(p.keyframeGroups ?? []), d.kfTracks);
  d.lightactPresets = clone(p.lightactPresets ?? []).map((x) => (o.keepMachinePath ? { ...x, projectPath: o.keepMachinePath(songId, x.id, x.projectPath) } : x));
  d.reuse = s.reuse ? clone(s.reuse) : undefined;
  d.resolume = sanitizeResolumeTimeline(s.resolume, d.kfTracks, d.paramGroups);
  d.unreal = sanitizeUnrealRecord(s.unreal, d.kfTracks);
  d.blender = sanitizeUnrealRecord(s.blender, d.kfTracks);
  d.disguise = sanitizeDisguiseRecord(s.disguise, d.kfTracks);
  d.touchdesigner = sanitizeTdRecord(s.touchdesigner, d.kfTracks);
  d.ableton = sanitizeAbletonOrigin(s.ableton);
  d.cues = clone(p.cues ?? []);
  d.seeded = true;
  const gridMoved = JSON.stringify(d.tempoMap ?? null) !== JSON.stringify(tempoMap ?? null);
  d.tempoMap = tempoMap;
  if (s.sections && s.sections.length) { d.sections = clone(s.sections); d.sectionsEdited = !!s.sectionsEdited; }
  else if (d.sections) { d.sections = undefined; d.sectionsEdited = false; }
  if (s.stems && s.stems.files) {
    const kept = d.stems && sameStemFiles(d.stems, s.stems) ? { buffers: d.stems.buffers, curves: d.stems.curves } : { buffers: {}, curves: {} };
    d.stems = { ...clone(s.stems), ...kept };
  } else if (d.stems) d.stems = undefined;
  // untimed 0.6.0 transcripts are dropped so the panel offers a re-scan
  d.lyrics = lyricsTimed(s.lyrics) ? clone(s.lyrics) : undefined;
  d.lyricsRemovedAt = d.lyrics ? undefined : s.lyricsRemovedAt;
  // the set-list entry
  const app = useApp.getState();
  const i = o.keepEntry ? -1 : app.songs.findIndex((x) => x.id === songId);
  if (i >= 0) {
    const cur = app.songs[i];
    const next: Partial<Song> = {};
    const channel = s.channel === 'left' || s.channel === 'right' ? s.channel : undefined;
    if (cur.name !== s.title) next.name = s.title;
    if (cur.tcOffset !== (s.tcOffset || '00:00:00:00')) next.tcOffset = s.tcOffset || '00:00:00:00';
    if (cur.channel !== channel) next.channel = channel;
    if (cur.bpm !== (s.bpm ?? null)) next.bpm = s.bpm ?? null;
    if (s.audio?.durationSec != null && cur.dur !== s.audio.durationSec) next.dur = s.audio.durationSec;
    if (JSON.stringify(cur.dj ?? null) !== JSON.stringify(djLinkOf(s.dj) ?? null)) next.dj = djLinkOf(s.dj);
    if (!cur.fingerprint && s.fingerprint) next.fingerprint = { ...s.fingerprint };
    if (o.relocate && s.audio?.path && cur.source !== s.audio.path) next.source = s.audio.path;
    // FILLER [0.58.0]: its loop, BPM, DEFAULT and MOODS follow the partition (BACKUP's copy)
    const filler = s.filler ? normalizeFillerSpec(s.filler) ?? undefined : undefined;
    if (JSON.stringify(cur.filler ?? null) !== JSON.stringify(filler ?? null)) next.filler = filler;
    if (Object.keys(next).length) useApp.getState().updateSong(i, next);
  }
  // a filler's timing is its bars at its BPM (fillers.ts): made again when they changed
  const fillerSpec = s.filler ? normalizeFillerSpec(s.filler) : null;
  if (fillerSpec) {
    const A0 = d.analysis;
    if (!A0 || A0.totalBeats !== fillerSpec.bars * 4 || Math.abs(A0.bpm - fillerSpec.bpm) > 1e-9) {
      d.analysis = fillerAnalysis(fillerSpec);
      if (E.songId === songId) { E.A = d.analysis; useApp.getState().bumpAnalysis(); }
    }
  }
  // the analysis follows the grid and the structure as an activation would make it (songs.ts activateSongNow)
  const A = d.analysis;
  if (A) {
    if (gridMoved) syncGrid(A, tempoMap);
    if (d.sections && d.sections !== A.sections) { A.sections.length = 0; A.sections.push(...d.sections); d.sections = A.sections; }
  }
  if (E.songId === songId) {
    E.notes = d.notes; E.kfTracks = d.kfTracks; E.paramGroups = d.paramGroups; E.kfGroups = d.kfGroups; E.cues = d.cues;
    if (E.kfSoloGroup && !E.kfGroups.some((g) => g.id === E.kfSoloGroup)) E.kfSoloGroup = null;
    if (A && (gridMoved || d.sections)) useApp.getState().bumpAnalysis();
  }
}

/** A song's Notch profiles become the partition's. */
export function applySongNotch(songId: string, n: NotchPart): void {
  songDataFor(songId).notchProfiles = clone(n?.notchProfiles ?? []);
}

const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * loadProject's step 4 (project.ts) for the keys given, in its order: lanes, laneCfg, bands, mappings (a RESPONSE or a
 * GATE that does not read is dropped, the untouched default DMX row is switched off), the timecode engines, the ★ curve
 * presets, the reuse library (one that does not read throws before anything changed), the settings —
 * useSettings.replace(applyOverlay(mergeSavedSettings(current, saved), overlay)): this computer's machine keys laid over
 * them BEFORE replace (G14), so no foreign device is ever opened, and replaced only when the result differs — the
 * song-id remap (`remap`), MIDI channels, REALTIME gains, MOODS. Layouts are loadProject's own (never a partition).
 */
export function applyProjectWide(parts: Partial<Record<PartKey, unknown>>, o: ApplyOpts = {}): void {
  const p = parts as Record<string, unknown>;
  if (own(p, 'reuseLibrary') && p.reuseLibrary) { const r = validateReuseLibrary(p.reuseLibrary); if (!r.ok) throw new Error(`Invalid reuse library: ${r.error}`); }
  if (own(p, 'lanes')) { E.lanes.length = 0; E.lanes.push(...clone((p.lanes as typeof E.lanes) || [])); }
  if (own(p, 'laneCfg')) {
    for (const k of Object.keys(E.laneCfg)) delete E.laneCfg[k];
    Object.assign(E.laneCfg, clone((p.laneCfg as typeof E.laneCfg) || {}));
    // CURVE LAB with SIGNAL NOTE selected wrote a config for a 'NOTE' lane that no lane is (fixed after 0.30.0): drop it
    delete E.laneCfg.NOTE;
  }
  if (own(p, 'bands')) {
    E.bands.length = 0;
    E.bands.push(...clone((p.bands as Band[]) || []).map(stripBand));
    if (!E.bands.some((b) => b.id === E.anSel)) E.anSel = E.bands[0]?.id ?? 'b1';
  }
  if (own(p, 'mappings')) {
    // a route saved before the FLOAT / INT chip has no argType: it loads as FLOAT (only a saved 'i' is an INT route)
    setMappings(clone((p.mappings as Mapping[]) || []).map((m) => {
      const next = { ...m, addrAuto: m.addrAuto ?? false, argType: routeArgType(m) };
      if (next.response !== undefined) {
        const parsed = validateRouteResponse(next.response);
        if (parsed.ok) next.response = parsed.response;
        else { delete next.response; log('warn', 'project', `${m.src || m.id} — invalid RESPONSE removed: ${parsed.error}`); }
      }
      if (next.ints !== undefined) { const ints = validateRouteInts(next.ints); if (ints) next.ints = ints; else delete next.ints; }
      if (next.gate !== undefined) {
        const g = validateRouteGate(next.gate);
        if (g.ok) next.gate = g.gate;
        else { delete next.gate; log('warn', 'project', `${m.src || m.id} — invalid GATE removed: ${g.error}`); }
      }
      // the untouched default DMX row sent nothing before Art-Net output existed; it must not start broadcasting now
      if (next.on && isLegacyDefaultDmxRoute(next)) {
        next.on = false;
        log('warn', 'project', `${next.src} → ${next.addr} switched off — the default DMX route now really sends Art-Net; switch it on in ROUTING if you want it`);
      }
      return next;
    }));
  }
  if (own(p, 'timecode')) setEngines(clone((p.timecode as { engines?: TcEngine[] } | null)?.engines || useTimecode.getState().engines));
  // the project's ★ presets are shown beside the device's, never written over them (the device keeps its own)
  if (own(p, 'curvePresets')) useCurvePresets.getState().setProject(clone((p.curvePresets as CurvePreset[]) || []));
  if (own(p, 'reuseLibrary')) setProjectReuseLibrary(p.reuseLibrary ?? emptyReuseLibrary());
  // a file saved before 0.18.0 has no pulseModel: it opens OFF (or FILE when it named its own model), never with the
  // mode of whatever project was open before
  if (own(p, 'settings') && p.settings) {
    const current = useSettings.getState().set;
    const next = applyOverlay(mergeSavedSettings(current, p.settings as Partial<Settings>), o.overlay ?? null);
    if (JSON.stringify(next) !== JSON.stringify(current)) useSettings.getState().replace(next);
  }
  // routes and transport values saved under a song's stored id follow it to its fingerprint id (loadProject step 2)
  if (o.remap) remapSongIds(o.remap);
  if (own(p, 'midiChans')) { const c = p.midiChans as MidiChan[] | null; setMidiChans(c && c.length ? clone(c) : DEFAULT_MIDI_CHANS()); }
  if (own(p, 'rtGains')) setRtGains(clone((p.rtGains as Record<string, number>) || {}));
  if (own(p, 'moods')) setMoods(clone((p.moods as Mood[]) || []));
}

/**
 * The set list becomes the LIVE computer's: songs added, removed and reordered by its exact ids (never settleSongIds:
 * the ids are the show's). A song already here keeps its entry (applySongWork updates it); a new one comes from its
 * project entry in `meta` (else from its row), its audio path through `relocate`, listed without audio until
 * `audioHere` says its file is on this computer. A removed song's engine data goes, unless the engine plays it (the
 * follower switches away first). The active song stays the same song.
 */
export function applySetlist(set: { songs: { id: string; sha256: string; size: number; durationSec: number; title: string; filler?: boolean }[] },
  meta: Record<string, ProjectSong>, o: ApplyOpts = {}): { added: string[]; removed: string[] } {
  const app = useApp.getState();
  const byId = new Map(app.songs.map((s) => [s.id, s]));
  const rows = (set?.songs ?? []).filter((r, i, all) => r && typeof r.id === 'string' && all.findIndex((x) => x.id === r.id) === i);
  const added: string[] = [];
  const songs: Song[] = rows.map((r) => {
    const have = byId.get(r.id);
    if (have) return have;
    added.push(r.id);
    const entry = meta[r.id];
    const ps = entry ? (o.relocate ? o.relocate(entry) : entry) : null;
    const fp = ps?.fingerprint ?? (r.sha256 ? { sha256: r.sha256, size: r.size, durationSec: r.durationSec || null } : undefined);
    // FILLER [0.58.0]: no audio to wait for (its block from its partition, else the row says it is one)
    const filler = ps?.filler ? normalizeFillerSpec(ps.filler) ?? undefined : r.filler ? normalizeFillerSpec({}) ?? undefined : undefined;
    return {
      id: r.id, name: ps?.title ?? r.title, dur: ps?.audio?.durationSec ?? (r.durationSec || null), bpm: ps?.bpm ?? null, nEv: null,
      tcOffset: ps?.tcOffset || '00:00:00:00',
      channel: ps?.channel === 'left' || ps?.channel === 'right' ? ps.channel : undefined,
      source: ps?.audio?.path ?? '',
      fingerprint: fp ? { ...fp } : undefined,
      missing: !filler && !(o.audioHere?.(r.id) ?? true),
      dj: djLinkOf(ps?.dj),
      ...(filler ? { filler } : {}),
      jobs: { stems: '—', analyze: '—', midi: '—', cues: '—' },
    };
  });
  const keep = new Set(songs.map((s) => s.id));
  const removed = app.songs.filter((s) => !keep.has(s.id)).map((s) => s.id);
  const order = (list: readonly Song[]) => list.map((s) => s.id).join('\n');
  if (!added.length && !removed.length && order(songs) === order(app.songs)) return { added, removed };
  const activeId = app.songs[app.activeSong]?.id;
  const act = songs.findIndex((s) => s.id === activeId);
  useApp.setState({ songs, activeSong: act >= 0 ? act : Math.max(0, Math.min(app.activeSong, songs.length - 1)) });
  for (const id of removed) if (E.songId !== id) dropSongData(id);
  return { added, removed };
}
