import { fitTempoMap, type TempoRange } from './tempoMap';
/**
 * Song library codec (pure). A song's work — signal notes, keyframe tracks,
 * cues, edited sections, stem metadata — lives in `Songs\<slug>\song.json`
 * next to `analysis.json`, the cached analysis. Songs are identified by the
 * SHA-256 of their audio bytes, so the same file added into any set restores
 * everything without re-analysing.
 */
import type { Analysis, CurveKey, Section } from './analysis';
import type { Cue, KfGroup, KfTrack, ParameterGroup, RealStems, SigNote, SongData } from './state';
import { sanitizeGroups } from './parameterGroups';
import { sanitizeKfGroups } from './kfGroups';
import type { NotchProfile } from './notchProfiles';
import type { LightActExportPreset } from './lightactTypes';
import type { SongReuseData } from './reuseTypes';
import { validateSongReuse } from './reuseValidation';
import { lyricsTimed, type Lyrics } from './lyricsTypes';
import type { Song } from '@/store/app';
import { b64ToF32, f32ToB64 } from '@/persist/b64';
import { join, safeFileName } from '@/persist/paths';
import type { DjLink } from './deckMatch';
import { sanitizeResolumeTimeline, type ResolumeSongTimeline } from './resolumeTimelineTypes';
import { sanitizeAbletonOrigin, type AbletonOrigin } from './abletonOrigin';

export const SONG_RECORD_V = 1;
/** v stays 1: parameter groups, Notch profiles and LightAct presets are optional fields an older build ignores */
/** bump when the analysis pipeline changes so stale caches are recomputed */
export const AN_CACHE_V = 1;
export const SONG_RECORD_FILE = 'song.json';
export const ANALYSIS_CACHE_FILE = 'analysis.json';
/** the ANALYSIS spectrogram in the song folder (spectroCache.ts) — named here so keepCaches can write a stamp for it */
export const SPECTRO_CACHE_FILE = 'spectro.bin';

export interface Fingerprint { sha256: string; size: number; durationSec: number | null }

export type StemsMeta = Omit<RealStems, 'buffers' | 'curves'>;

export interface SongRecord {
  v: number;
  /** `song_<sha256[0:12]>` */
  id: string;
  title: string;
  fingerprint: Fingerprint;
  /** last known audio location */
  audio: { path: string; name: string };
  tcOffset: string;
  /** music channel ('left' | 'right'); absent = stereo */
  channel?: 'left' | 'right';
  bpm: number | null;
  tempoMap?: TempoRange[];
  sections?: Section[];
  sectionsEdited?: boolean;
  notes: SigNote[];
  kfTracks: KfTrack[];
  /** parameters (float / vector) made of the lanes above — without this a song re-added to a set lost its groups and bindings */
  paramGroups?: ParameterGroup[];
  /** KEYFRAMES groups [0.49.0] the lanes above sit in — absent when the song has none */
  kfGroups?: KfGroup[];
  notchProfiles?: NotchProfile[];
  lightactPresets?: LightActExportPreset[];
  reuse?: SongReuseData;
  resolume?: ResolumeSongTimeline;
  cues: Cue[];
  seeded: boolean;
  stems?: StemsMeta;
  /** word-timed lyrics from the vocal stem */
  lyrics?: Lyrics;
  /** DECK SYNC: the rekordbox track this song is */
  dj?: DjLink;
  /** [0.56.0] where the song sits in the Ableton Live Set it was imported from */
  ableton?: AbletonOrigin;
  /** analysis.json present, written with this AN_CACHE_V */
  analysisCache?: { v: number; file: string };
  /** Source/<file name>: the original audio file, kept here in case the one it was added from goes (sourceCopy.ts) [0.65.4] */
  audioCopy?: { file: string; sha256: string };
  /** the music channel as a mono WAV in the song folder (instant loads); dropped when the channel changes */
  audioCache?: { file: string; channel: 'left' | 'right'; bits: number; sha256: string };
  /** cache/tc-<side>-16.wav: the timecode side (the channel opposite the music) as mono, for TIMECODE OUTPUT */
  tcCache?: { file: string; channel: 'left' | 'right'; bits: number; sha256: string };
  /**
   * spectro.bin: the ANALYSIS spectrogram, built from these bytes on this music channel (spectroCache.ts) — read only for
   * a song of those bytes on that channel. Absent: a record of an earlier build, whose spectro.bin is taken as built from
   * the record's bytes on the record's channel (loadSpectroCache, then stamped); keepCaches writes that down when either changes.
   */
  spectroCache?: { file: string; sha256: string; channel: 'left' | 'right' | 'stereo' };
  savedAt: string;
}

export interface AnalysisCache {
  v: number;
  id: string;
  sha256: string;
  /** channel the analysis ran on ('left' | 'right'); absent = stereo */
  channel?: string;
  dur: number;
  sr: number;
  bpm: number;
  beatDur: number;
  totalBeats: number;
  beats: number[];
  downbeats: number[];
  events: Analysis['events'];
  sections: Section[];
  bassNotes: Analysis['bassNotes'];
  /** base64 little-endian Float32 per curve */
  curves: Record<CurveKey, string>;
  flux: string;
  wpk: string;
}

const clone = <T,>(o: T): T => JSON.parse(JSON.stringify(o)) as T;

export function stemsMeta(st: RealStems | StemsMeta | undefined): StemsMeta | undefined {
  if (!st || !st.files) return undefined;
  return { jobId: st.jobId, dir: st.dir, trackDir: st.trackDir, backend: st.backend, model: st.model, channel: st.channel, files: clone(Object.fromEntries(Object.entries(st.files).map(([k, f]) => [k, { path: f.path }]))) };
}

/** Build the library record for a song from the set-list entry and its engine data. */
export function recordFromSong(song: Song, d: SongData, fp: Fingerprint): SongRecord {
  const secs = d.sections ?? d.analysis?.sections;
  return {
    v: SONG_RECORD_V,
    id: song.id,
    title: song.name,
    fingerprint: { sha256: fp.sha256, size: fp.size, durationSec: fp.durationSec ?? song.dur ?? d.analysis?.dur ?? null },
    audio: { path: song.source, name: song.source.replace(/^.*[\\/]/, '') },
    tcOffset: song.tcOffset,
    channel: song.channel === 'left' || song.channel === 'right' ? song.channel : undefined,
    bpm: song.bpm ?? d.analysis?.bpm ?? null,
    sections: secs ? clone(secs) : undefined,
    sectionsEdited: !!d.sectionsEdited,
    tempoMap: d.tempoMap ? clone(d.tempoMap) : undefined,
    notes: clone(d.notes),
    kfTracks: clone(d.kfTracks),
    paramGroups: d.paramGroups?.length ? clone(d.paramGroups) : undefined,
    kfGroups: d.kfGroups?.length ? clone(d.kfGroups) : undefined,
    notchProfiles: d.notchProfiles?.length ? clone(d.notchProfiles) : undefined,
    lightactPresets: d.lightactPresets?.length ? clone(d.lightactPresets) : undefined,
    reuse: d.reuse ? clone(d.reuse) : undefined,
    resolume: d.resolume ? clone(d.resolume) : undefined,
    cues: clone(d.cues),
    seeded: d.seeded,
    stems: stemsMeta(d.stems),
    lyrics: d.lyrics ? clone(d.lyrics) : undefined,
    dj: song.dj ? clone(song.dj) : undefined,
    ableton: d.ableton ? clone(d.ableton) : undefined,
    analysisCache: d.analysis ? { v: AN_CACHE_V, file: ANALYSIS_CACHE_FILE } : undefined,
    savedAt: new Date().toISOString(),
  };
}

/**
 * Restore a song's work from its record (audio and analysis are attached separately). The tempo map is fitted to the
 * record's audio (tempoMap.ts fitTempoMap) before anything is put in place: a map with ranges past the end — a record
 * made against a longer cut — threw half-way, after the notes and cues, and the stems, sections and lyrics never came.
 */
export function applyRecordToSong(rec: SongRecord, d: SongData): void {
  const tempoMap = fitTempoMap(rec.tempoMap, rec.fingerprint?.durationSec ?? Infinity);
  d.notes = clone(rec.notes || []);
  d.kfTracks = clone(rec.kfTracks || []);
  d.paramGroups = sanitizeGroups(clone(rec.paramGroups || []), d.kfTracks);
  d.kfGroups = sanitizeKfGroups(clone(rec.kfGroups || []), d.kfTracks);
  d.notchProfiles = clone(rec.notchProfiles || []);
  d.lightactPresets = clone(rec.lightactPresets || []);
  const reuse = rec.reuse ? validateSongReuse(rec.reuse) : null;
  d.reuse = reuse?.ok ? reuse.data : undefined;
  d.resolume = sanitizeResolumeTimeline(rec.resolume, d.kfTracks, d.paramGroups);
  d.cues = clone(rec.cues || []);
  d.tempoMap = tempoMap;
  d.seeded = !!rec.seeded || d.notes.length > 0;
  if (rec.sections && rec.sections.length) { d.sections = clone(rec.sections); d.sectionsEdited = !!rec.sectionsEdited; }
  if (rec.stems && rec.stems.files) d.stems = { ...clone(rec.stems), buffers: {}, curves: {} };
  if (lyricsTimed(rec.lyrics)) d.lyrics = clone(rec.lyrics);
  d.ableton = sanitizeAbletonOrigin(rec.ableton);
}

/** What a record restores, for the log line: "3 notes · 2 tracks · 4 cues · stems". */
export function recordSummary(rec: SongRecord): string {
  const parts = [`${rec.notes?.length ?? 0} notes`, `${rec.kfTracks?.length ?? 0} tracks`, `${rec.cues?.length ?? 0} cues`];
  if (rec.paramGroups?.length) parts.push(`${rec.paramGroups.length} parameter${rec.paramGroups.length === 1 ? '' : 's'}`);
  if (rec.kfGroups?.length) parts.push(`${rec.kfGroups.length} group${rec.kfGroups.length === 1 ? '' : 's'}`);
  if (rec.resolume) parts.push(`${rec.resolume.placements.length} Resolume clips · ${rec.resolume.effectWindows.length} composition FX windows`);
  if (rec.sectionsEdited) parts.push('edited sections');
  if (rec.stems) parts.push(`${Object.keys(rec.stems.files).length} stems`);
  if (rec.lyrics) parts.push(`${rec.lyrics.lines.reduce((n, ln) => n + ln.words.length, 0)} lyric words`);
  if (rec.analysisCache) parts.push('cached analysis');
  return parts.join(' · ');
}

export function encodeAnalysis(A: Analysis, id: string, sha256: string, channel?: string): AnalysisCache {
  const curves = {} as Record<CurveKey, string>;
  for (const k of Object.keys(A.C) as CurveKey[]) curves[k] = f32ToB64(A.C[k]);
  return {
    v: AN_CACHE_V, id, sha256, channel: channel === 'left' || channel === 'right' ? channel : undefined,
    dur: A.dur, sr: A.sr, bpm: A.bpm, beatDur: A.beatDur, totalBeats: A.baseGrid?.totalBeats ?? A.totalBeats,
    beats: [...(A.baseGrid?.beats ?? A.beats)], downbeats: [...(A.baseGrid?.downbeats ?? A.downbeats)], events: clone(A.events), sections: clone(A.sections), bassNotes: clone(A.bassNotes),
    curves, flux: f32ToB64(A.flux), wpk: f32ToB64(A.wpk),
  };
}

/** Null when the cache is from another pipeline version, another file, or another channel mix. */
export function decodeAnalysis(c: AnalysisCache | null | undefined, expectSha?: string, expectChannel?: string): Analysis | null {
  if (!c || c.v !== AN_CACHE_V || !c.curves || !c.curves.energy) return null;
  if (expectSha && c.sha256 && c.sha256 !== expectSha) return null;
  if ((c.channel || 'stereo') !== (expectChannel || 'stereo')) return null;
  const C = {} as Record<CurveKey, Float32Array>;
  for (const k of Object.keys(c.curves) as CurveKey[]) C[k] = b64ToF32(c.curves[k]);
  if (!C.full && C.energy) C.full = C.energy;
  const events = c.events || { KICK: [], SNARE: [], HAT: [] };
  const allEvents = [
    ...events.KICK.map((e) => ({ ...e, kind: 'KICK' as const })),
    ...events.SNARE.map((e) => ({ ...e, kind: 'SNARE' as const })),
    ...events.HAT.map((e) => ({ ...e, kind: 'HAT' as const })),
  ].sort((a, b) => a.t - b.t);
  return {
    dur: c.dur, sr: c.sr, C, pitchData: new Float32Array(0), wpk: b64ToF32(c.wpk), flux: b64ToF32(c.flux),
    bpm: c.bpm, beatDur: c.beatDur, beats: [...c.beats], downbeats: [...c.downbeats], events: clone(events), allEvents,
    sections: clone(c.sections || []), bassNotes: clone(c.bassNotes || []), totalBeats: c.totalBeats,
  };
}

/** Where the record says the library's copy of the song's audio is (sourceCopy.ts; not looked up); null when it names none of these bytes. */
export function copyPathOf(entry: { dir: string; record: SongRecord }): string | null {
  const c = entry.record.audioCopy;
  return c?.file && c.sha256 === entry.record.fingerprint?.sha256 ? join(entry.dir, ...c.file.split('/')) : null;
}

/** Every place the record knows the song's audio at: the file it was added from, then the library's copy of it [0.65.4]. */
export function audioPathsOf(entry: { dir: string; record: SongRecord }): string[] {
  return [entry.record.audio?.path, copyPathOf(entry)].filter((p): p is string => !!p);
}

/**
 * The caches (and the audio copy) `prev` names that still fit `rec`, carried over: made from the same bytes, with the
 * music on the same channel (the timecode cache: on the side opposite it). The analysis cache only while `rec` names none of its own.
 * The spectrogram's stamp is carried whatever `rec` is now: it says what the folder's spectro.bin was built from, and
 * loadSpectroCache reads the file only for a song of those bytes on that channel. A `prev` naming none is a record of an
 * earlier build, whose spectro.bin is taken as built from its own bytes on its own channel — so when `rec` changes
 * either, that is written down as a stamp: with no field, `rec` would vouch for the old file on the new channel.
 */
export function keepCaches(rec: SongRecord, prev: SongRecord | null | undefined): SongRecord {
  if (!prev) return rec;
  const sha = rec.fingerprint?.sha256 || '';
  const prevSha = prev.fingerprint?.sha256 || '';
  const prevChannel = prev.channel ?? 'stereo';
  if (!rec.spectroCache && prev.spectroCache) rec.spectroCache = prev.spectroCache;
  else if (!rec.spectroCache && prevSha && (prevSha !== sha || prevChannel !== (rec.channel ?? 'stereo'))) rec.spectroCache = { file: SPECTRO_CACHE_FILE, sha256: prevSha, channel: prevChannel };
  if (prevSha !== sha) return rec;
  if (!rec.analysisCache && prev.analysisCache) rec.analysisCache = prev.analysisCache;
  if (!rec.audioCopy && prev.audioCopy?.sha256 === sha) rec.audioCopy = prev.audioCopy;
  if (prev.audioCache && prev.audioCache.channel === rec.channel) rec.audioCache = prev.audioCache;
  if (prev.tcCache && rec.channel && prev.tcCache.channel !== rec.channel) rec.tcCache = prev.tcCache;
  return rec;
}

const hasLaneWork = (r: SongRecord) => (r.kfTracks || []).some((t) => t.keys?.length) || !!r.paramGroups?.length;

/**
 * Relink audio… onto audio the library already has a record for (libraryStore.ts relinkSongRecord): one record for
 * the two, so the existing one is not overwritten by the relinked song's. The song's work wins wherever it has any —
 * notes, the keyframe lanes with the parameters, presets, Resolume timeline and reuse data made of them (one unit:
 * they name the lanes), cues, edited sections, its tempo map, lyrics, deck link — and the existing record's fills
 * whatever the song has none of. What was made from these very bytes comes from the existing record: its stems, the
 * analysis' sections when the song's are not edited, and its caches. The set-list fields (title, path, TC offset,
 * channel) stay the song's.
 */
export function mergeSongRecords(song: SongRecord, existing: SongRecord): SongRecord {
  const out: SongRecord = { ...song };
  if (!song.notes?.length && existing.notes?.length) { out.notes = clone(existing.notes); out.seeded = true; }
  if (!hasLaneWork(song) && hasLaneWork(existing)) {
    const opt = <T,>(o: T | undefined): T | undefined => (o === undefined ? undefined : clone(o));
    Object.assign(out, { kfTracks: clone(existing.kfTracks), paramGroups: opt(existing.paramGroups), kfGroups: opt(existing.kfGroups), notchProfiles: opt(existing.notchProfiles), lightactPresets: opt(existing.lightactPresets), resolume: opt(existing.resolume), reuse: opt(existing.reuse) });
  }
  if (!song.cues?.length && existing.cues?.length) out.cues = clone(existing.cues);
  if (!song.sectionsEdited && existing.sections?.length) { out.sections = clone(existing.sections); out.sectionsEdited = !!existing.sectionsEdited; }
  if (!song.tempoMap?.length && existing.tempoMap?.length) out.tempoMap = clone(existing.tempoMap);
  if (!song.lyrics && existing.lyrics) out.lyrics = clone(existing.lyrics);
  if (!song.dj && existing.dj) out.dj = clone(existing.dj);
  if (existing.stems?.files) out.stems = clone(existing.stems);
  return keepCaches(out, existing);
}

/** Two lengths this close are the same file's (seconds): a moved file before it was hashed, a relink to the same cut re-encoded or re-tagged. */
export const SAME_LENGTH_SEC = 0.05;

export interface MatchProbe { sha256?: string; size?: number; durationSec?: number | null; name?: string; path?: string }

/**
 * Find the record for an audio file: fingerprint first, then size + duration
 * + file name (a file moved before it was hashed), then the last known path.
 */
export function matchRecord<T extends { record: SongRecord }>(entries: T[], probe: MatchProbe): T | null {
  if (probe.sha256) {
    const hit = entries.find((e) => e.record.fingerprint?.sha256 === probe.sha256);
    if (hit) return hit;
  }
  if (probe.size && probe.name) {
    const hit = entries.find((e) => {
      const fp = e.record.fingerprint;
      if (!fp || fp.size !== probe.size) return false;
      if (probe.durationSec != null && fp.durationSec != null && Math.abs(fp.durationSec - probe.durationSec) > SAME_LENGTH_SEC) return false;
      return e.record.audio?.name?.toLowerCase() === probe.name!.toLowerCase();
    });
    if (hit) return hit;
  }
  if (probe.path) {
    const p = probe.path.replace(/\\/g, '/').toLowerCase();
    const hit = entries.find((e) => (e.record.audio?.path || '').replace(/\\/g, '/').toLowerCase() === p);
    if (hit) return hit;
  }
  return null;
}

/**
 * Folder name for a song: its title, suffixed with the id tail when another song already uses it — and numbered when
 * that is taken too (two records of different audio can share an id: songIdentity.ts), so no two songs share a folder.
 */
export function slugFor(title: string, id: string, taken: Iterable<string>): string {
  const base = safeFileName(title, 'Untitled song');
  const used = new Set([...taken].map((s) => s.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  const tail = id.replace(/^song_/, '').slice(-6);
  let name = `${base} (${tail})`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} (${tail}-${n})`;
  return name;
}
