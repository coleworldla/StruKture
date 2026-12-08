/**
 * BACKUP STRUKTURE [0.43.0] — the project as partitions (§2.5, G12): one per song's work, one per song's Notch profiles,
 * the set list, the meta and each project-wide key, each hashed so the LIVE computer sends only what changed and the
 * STANDBY applies only that. Pure (type imports and the cue origin only).
 *
 *   meta            {name, smpteRate, schema}
 *   setlist         {songs:[{id, sha256, size, durationSec, title}]} — order and identity only
 *   song:<id>       the song's ProjectSong entry and its notes, keyframe tracks, cues, parameter groups, LightAct presets
 *   notch:<id>      the song's Notch profiles (about 280 KB each: never on the 250 ms path, §2.5)
 *   project-wide    lanes, laneCfg, mappings, bands, timecode, curvePresets, reuseLibrary, settings (whole: the machine-key
 *                   overlay is applied on the receiving side), midiChans, rtGains, moods
 *   never           layouts, activeSongId, savedAt and the v1 copies (setlist[], cues[], mappings[]: made from the block)
 *
 * The arrays of a song's partitions carry no songId; assemblePartitions puts it back last, as serializeProject writes it,
 * so a show cut into partitions and assembled again is the show (minus the three keys that never travel). The v1 copies
 * are made here for both (withV1Copies): serializeProject and the assembled file write them one way.
 */
import type { ProjectFile, ProjectSong, StruktureBlock } from './project';
import type { Cue, KfGroup, KfTrack, ParameterGroup, SigNote } from './state';
import type { LightActExportPreset } from './lightactTypes';
import type { NotchProfile } from './notchProfiles';
import { cueFrom } from './cueOrigin';

export type PartKey = 'meta' | 'setlist' | `song:${string}` | `notch:${string}` | 'lanes' | 'laneCfg' | 'mappings' | 'bands'
  | 'timecode' | 'curvePresets' | 'reuseLibrary' | 'settings' | 'midiChans' | 'rtGains' | 'moods';

/** the project-wide keys, each its own partition (`settings` whole: the machine-key overlay is applied on the receiving side) */
export const PROJECT_WIDE_KEYS: readonly PartKey[] = Object.freeze(['lanes', 'laneCfg', 'mappings', 'bands', 'timecode', 'curvePresets', 'reuseLibrary', 'settings', 'midiChans', 'rtGains', 'moods'] as PartKey[]);

/** a song's work: its ProjectSong entry and its arrays, without songId */
export interface SongPart { song: ProjectSong; notes: SigNote[]; keyframeTracks: KfTrack[]; cues: Cue[]; parameterGroups: ParameterGroup[]; lightactPresets: LightActExportPreset[]; /** [0.49.0] absent when the song has none */ keyframeGroups?: KfGroup[] }
/** a song's Notch profiles (about 280 KB each), without songId */
export interface NotchPart { notchProfiles: NotchProfile[] }
export interface Part { key: PartKey; hash: string; text: string }
/** the set list's partition: order and identity only */
/** `filler`: a FILLER slot [0.58.0] (no audio: the copy never waits for its file) */
export interface SetlistPart { songs: { id: string; sha256: string; size: number; durationSec: number; title: string; filler?: boolean }[] }
export interface MetaPart { name: string; smpteRate: string; schema: number }

/** FNV-1a 64 over the text's UTF-16 code units (two 32-bit lanes, Math.imul), as 16 hex, '-' and the length in base 36. */
export function hashText(s: string): string {
  let hi = 0xcbf29ce4, lo = 0x84222325;
  for (let i = 0; i < s.length; i++) {
    lo = (lo ^ s.charCodeAt(i)) >>> 0;
    // × 0x100000001b3 = × 0x1b3 + << 40
    const p = lo * 0x1b3;
    const carry = Math.floor(p / 4294967296);
    hi = (Math.imul(hi, 0x1b3) + carry + (lo << 8)) >>> 0;
    lo = p >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}-${s.length.toString(36)}`;
}

/** A partition's text as it travels and is hashed: its JSON (a key the file lacks is `null`). */
export function partText(v: unknown): string {
  return JSON.stringify(v) ?? 'null';
}

export const songKey = (id: string): PartKey => `song:${id}`;
export const notchKey = (id: string): PartKey => `notch:${id}`;
/** the song id of a `song:` or `notch:` key, else null */
export function songIdOfKey(k: string): string | null {
  return k.startsWith('song:') ? k.slice(5) : k.startsWith('notch:') ? k.slice(6) : null;
}
export function isPartKey(k: unknown): k is PartKey {
  return typeof k === 'string' && (k === 'meta' || k === 'setlist' || (PROJECT_WIDE_KEYS as readonly string[]).includes(k)
    || ((k.startsWith('song:') || k.startsWith('notch:')) && !!songIdOfKey(k)));
}

/**
 * The order a STANDBY applies a batch in (§2.6): the settings first (the overlay before anything opens a device), the
 * set list before the songs it adds, the songs before the routes that may name them.
 */
export const APPLY_ORDER: readonly string[] = Object.freeze(['settings', 'meta', 'setlist', 'song', 'notch', 'mappings', 'lanes', 'laneCfg', 'bands', 'timecode', 'curvePresets', 'reuseLibrary', 'midiChans', 'rtGains', 'moods']);
/** A batch's keys in APPLY_ORDER (songs in the order given). */
export function applyOrder<T extends string>(keys: readonly T[]): T[] {
  const rank = (k: string) => { const i = APPLY_ORDER.indexOf(songIdOfKey(k) !== null ? k.slice(0, k.indexOf(':')) : k); return i < 0 ? APPLY_ORDER.length : i; };
  return keys.map((k, i) => ({ k, i })).sort((a, b) => rank(a.k) - rank(b.k) || a.i - b.i).map((x) => x.k);
}

/** Every partition a project file has: meta, the set list, each song's work and Notch profiles, the project-wide keys. */
export function partKeysFor(file: ProjectFile): PartKey[] {
  const ids = (file?.strukture?.songs ?? []).map((s) => s.id);
  return ['meta', 'setlist', ...ids.map((id) => `song:${id}` as PartKey), ...ids.map((id) => `notch:${id}` as PartKey), ...PROJECT_WIDE_KEYS];
}

/** a song's set-list row, from its ProjectSong entry */
export function setlistRow(s: ProjectSong): SetlistPart['songs'][number] {
  return { id: s.id, sha256: s.fingerprint?.sha256 ?? '', size: s.fingerprint?.size ?? 0, durationSec: s.audio?.durationSec ?? 0, title: s.title, ...(s.filler ? { filler: true } : {}) };
}

const withoutSongId = <T extends { songId: string }>(x: T): Omit<T, 'songId'> => { const { songId: _s, ...rest } = x; return rest; };

/**
 * The partitions of a whole serializeProject() — all of them, or only those asked for. Values are read from the file
 * (the song arrays rebuilt without songId); nothing is cloned: a caller that changes one serialises it first.
 */
export function cutPartitions(file: ProjectFile, only?: ReadonlySet<PartKey>): Map<PartKey, unknown> {
  const out = new Map<PartKey, unknown>();
  const p = file?.strukture;
  if (!p) return out;
  const want = (k: PartKey) => !only || only.has(k);
  if (want('meta')) out.set('meta', { name: p.name ?? file.name, smpteRate: file.smpteRate, schema: p.schema } satisfies MetaPart);
  const songs = Array.isArray(p.songs) ? p.songs : [];
  if (want('setlist')) out.set('setlist', { songs: songs.map(setlistRow) } satisfies SetlistPart);
  const songIds = songs.filter((s) => want(songKey(s.id))).map((s) => s.id);
  const notchIds = songs.filter((s) => want(notchKey(s.id))).map((s) => s.id);
  if (songIds.length) {
    const ids = new Set(songIds);
    const bucket = new Map<string, Omit<SongPart, 'song'>>(songIds.map((id) => [id, { notes: [], keyframeTracks: [], cues: [], parameterGroups: [], lightactPresets: [] }]));
    const into = <T extends { songId: string }>(list: readonly T[] | undefined, field: keyof Omit<SongPart, 'song'>) => {
      for (const x of list ?? []) if (ids.has(x.songId)) (bucket.get(x.songId)![field] as unknown[]).push(withoutSongId(x));
    };
    into(p.notes, 'notes');
    into(p.keyframeTracks, 'keyframeTracks');
    into(p.cues, 'cues');
    into(p.parameterGroups, 'parameterGroups');
    into(p.lightactPresets, 'lightactPresets');
    // KEYFRAMES groups [0.49.0]: only a song that has some carries the field (a song without writes what 0.48 wrote)
    for (const g of p.keyframeGroups ?? []) if (ids.has(g.songId)) { const b = bucket.get(g.songId)!; (b.keyframeGroups ??= []).push(withoutSongId(g) as KfGroup); }
    for (const s of songs) if (ids.has(s.id)) out.set(songKey(s.id), { song: s, ...bucket.get(s.id)! });
  }
  if (notchIds.length) {
    const ids = new Set(notchIds);
    const bucket = new Map<string, NotchProfile[]>(notchIds.map((id) => [id, []]));
    for (const n of p.notchProfiles ?? []) if (ids.has(n.songId)) bucket.get(n.songId)!.push(withoutSongId(n) as NotchProfile);
    for (const id of notchIds) out.set(notchKey(id), { notchProfiles: bucket.get(id)! } satisfies NotchPart);
  }
  for (const k of PROJECT_WIDE_KEYS) if (want(k)) out.set(k, (p as unknown as Record<string, unknown>)[k] ?? null);
  return out;
}

function tcToSecPlain(tc: string): number {
  const m = /^(\d+):(\d+):(\d+):(\d+)$/.exec(tc || '');
  if (!m) return 0;
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 30;
}

/**
 * The file around a strukture block: the v1 top-level keys the native bridge and TouchDesigner tooling read (setlist,
 * cues, mappings — made from the block, never kept apart) in serializeProject's order.
 */
export function withV1Copies(strukture: StruktureBlock, name: string, smpteRate: string): ProjectFile {
  return {
    version: 1,
    name,
    smpteRate,
    // (the v1 set list is audio: a FILLER [0.58.0] is not in it)
    setlist: strukture.songs.filter((s) => !s.filler).map((s) => ({ id: s.id, title: s.title, startSec: 0, durationSec: s.audio?.durationSec ?? 0, tcOffsetSec: tcToSecPlain(s.tcOffset), audioSourcePath: s.audio?.path ?? '' })),
    cues: strukture.cues.map((c) => ({ id: c.id, name: c.name, kind: 'point', timeSec: c.t,
      durationSec: c.src?.kind === 'rb' && c.src.ms != null && c.src.endMs != null ? Math.max(0, (c.src.endMs - c.src.ms) / 1000) : null,
      color: c.color ?? '#4ec9e8', tags: [c.dept, c.songId, ...(cueFrom(c) ? [cueFrom(c) === 'rb' ? 'rekordbox' : cueFrom(c) === 'ableton' ? 'ableton' : 'reaper'] : [])], enabled: true, notes: c.notes })),
    mappings: strukture.mappings.map((m) => ({ id: m.id, enabled: m.on, source: m.curve, sourceType: m.kind === 'OSC' ? 'analysis' : '', path: m.addr, min: 0, max: 1, mode: m.kind.toLowerCase(), argType: m.argType === 'i' ? 'i' : 'f', destId: null })),
    strukture,
  };
}

/**
 * The inverse of cutPartitions, for a full sync: the songs in the set list's order (a song whose partition is missing
 * gets a bare entry from its row), their arrays with songId put back last. `activeSongId` null, `savedAt` '' and no
 * `layouts` (they never travel: the STANDBY keeps its own layouts, and the follower picks the song).
 */
export function assemblePartitions(parts: ReadonlyMap<PartKey, unknown>, name: string): ProjectFile {
  const meta = (parts.get('meta') ?? {}) as Partial<MetaPart>;
  const set = ((parts.get('setlist') ?? { songs: [] }) as SetlistPart).songs ?? [];
  const song = (id: string) => parts.get(songKey(id)) as SongPart | undefined;
  const songs: ProjectSong[] = set.map((r) => song(r.id)?.song ?? {
    id: r.id, title: r.title, audio: { path: '', durationSec: r.durationSec || null }, tcOffset: '00:00:00:00', bpm: null,
    fingerprint: r.sha256 ? { sha256: r.sha256, size: r.size, durationSec: r.durationSec || null } : undefined,
    // a FILLER [0.58.0] whose partition is missing is still one (4 bars at 120 BPM until its partition comes)
    ...(r.filler ? { filler: { bars: 4, bpm: 120 } } : {}),
  });
  const each = <K extends keyof Omit<SongPart, 'song'>>(field: K) =>
    set.flatMap((r) => ((song(r.id)?.[field] ?? []) as object[]).map((x) => ({ ...x, songId: r.id })));
  const wide = (k: PartKey) => parts.get(k) ?? undefined;
  const settings = (wide('settings') ?? {}) as StruktureBlock['settings'];
  const strukture = {
    schema: typeof meta.schema === 'number' ? meta.schema : 0,
    savedAt: '',
    name: meta.name || name,
    songs,
    activeSongId: null,
    lanes: (wide('lanes') ?? []) as StruktureBlock['lanes'],
    laneCfg: (wide('laneCfg') ?? {}) as StruktureBlock['laneCfg'],
    notes: each('notes') as StruktureBlock['notes'],
    keyframeTracks: each('keyframeTracks') as StruktureBlock['keyframeTracks'],
    cues: each('cues') as StruktureBlock['cues'],
    parameterGroups: each('parameterGroups') as NonNullable<StruktureBlock['parameterGroups']>,
    notchProfiles: set.flatMap((r) => ((parts.get(notchKey(r.id)) as NotchPart | undefined)?.notchProfiles ?? []).map((n) => ({ ...n, songId: r.id }))),
    lightactPresets: each('lightactPresets') as NonNullable<StruktureBlock['lightactPresets']>,
    ...(set.some((r) => song(r.id)?.keyframeGroups?.length) ? { keyframeGroups: each('keyframeGroups') as NonNullable<StruktureBlock['keyframeGroups']> } : {}),
    mappings: (wide('mappings') ?? []) as StruktureBlock['mappings'],
    bands: (wide('bands') ?? []) as StruktureBlock['bands'],
    timecode: (wide('timecode') ?? { engines: [] }) as StruktureBlock['timecode'],
    layouts: undefined as unknown as StruktureBlock['layouts'],
    curvePresets: (wide('curvePresets') ?? []) as StruktureBlock['curvePresets'],
    reuseLibrary: wide('reuseLibrary') as StruktureBlock['reuseLibrary'],
    settings,
    midiChans: wide('midiChans') as StruktureBlock['midiChans'],
    rtGains: wide('rtGains') as StruktureBlock['rtGains'],
    moods: wide('moods') as StruktureBlock['moods'],
  } satisfies StruktureBlock;
  const label = meta.name || name;
  return withV1Copies(strukture, label, meta.smpteRate || settings?.fps || '30');
}

/** The hashes of a whole file's partitions (a show file on disk compared with the copy: the side copy, §2.13). */
export function partitionHashes(file: ProjectFile): Map<PartKey, string> {
  const out = new Map<PartKey, string>();
  for (const [k, v] of cutPartitions(file)) out.set(k, hashText(partText(v)));
  return out;
}
