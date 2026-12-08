/**
 * Ableton Live Sets [0.53.0] — a Live Set brought into the active song: the set's tempo as its tempo map, the named
 * clips of one track as its sections, the locators inside it as cues, its TC offset from where it sits in the set, the
 * MIDI tracks' notes as SIGNAL NOTES and the automation as KEYFRAMES lanes — in one undo step (the TC offset in it too:
 * pushUndo({ tcOffset }), the one step that carries it) with one LOG line under `ableton`. The reading
 * is engine/ableton.ts, the plan engine/abletonPlan.ts. The song that is playing is refused (its grid, cues and lanes do
 * not change mid-song), and so is a song that is not the active one (activate it first: its analysis is needed).
 */
import { E, setNotes, songDataFor, type KfGroup, type KfTrack, type SigNote } from './state';
import { alsClock, alsText, parseAls, AlsFileError, type AlsSet } from './ableton';
import { ALS_PARTS, DEFAULT_TC_START, defaultSectionsFrom, LIVE_LANE_PREFIX, liveBarBeat, locatorsInOrder, matchLocator, planAbletonImport, sectionTrackOf, stretchFor, tracksInStretch, type AlsChoice, type AlsPart, type AlsPlan, type SectionSource } from './abletonPlan';
import { originInSet, setSignature, tempoSignature, type AbletonOrigin } from './abletonOrigin';
import type { FindResult } from './abletonFindRun';
import { bumpCues, isPlayingSong, useCues } from './cues';
import { bumpNotes, discardLastUndo, newNoteId, pushUndo, rollbackLastUndo, snLegal, undoTop } from './notes';
import { bumpKeyframes, newTrackId } from './keyframes';
import { setKfGroups } from './kfGroupEdits';
import { laneLocked, newGroupId } from './kfGroups';
import { fitDur } from './lanesToNotes';
import { refreshSections } from './sections';
import { retimeActiveSong } from './tempo';
import { newParamId } from './parameterGroups';
import { markProjectDirty } from './projectStore';
import { heldBackFor, heldBackWhy, readAnalysisCache, scheduleSongRecordWrite, songEntry } from './libraryStore';
import { refuseSlowDrive } from './reaperImport';
import { linearNoteKf, LINEAR_NOTE_CURVE } from './midiNotes';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { setAbletonTcStart, usePrefs } from '@/persist/prefs';
import { basename, fs, join, safeFileName } from '@/persist/fs';
import { log } from '@/log/log';
import { fmt, normalizeTc, parseTc, tcFps } from '@/time/smpte';

export type AlsBy = 'ui' | 'mcp';
const mcpTag = (by?: AlsBy) => (by === 'mcp' ? ' (mcp)' : '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** a Live Set larger than this on disk is refused (the 26-song show it was built on is 2.7 MB) */
const MAX_BYTES = 256 * 1024 * 1024;
export const ALS_PICK_FILTER = '*.als';
export const ALS_ACCEPT = '.als';
/** the group the imported KEYFRAMES lanes go into, one sub-group a Live track */
export const LIVE_GROUP = 'LIVE SET';
const LANE_COLOURS = ['#7dd8ff', '#ff4d8f', '#ffc94d', '#6ee7b7', '#b48cff', '#ff8a3d', '#ff5c33', '#4ec9e8'];

// ---------- reading ----------

/** the set read last, by path, size and time: the dialog's preview and its import (and get_ableton_set → import_ableton) read it once */
let cached: { key: string; set: AlsSet } | null = null;
let cacheTimer: ReturnType<typeof setTimeout> | undefined;
/** a parsed set is large (every note and breakpoint): kept two minutes after its last use, not for the session */
function keep(key: string, set: AlsSet): AlsSet {
  cached = { key, set };
  clearTimeout(cacheTimer);
  cacheTimer = setTimeout(() => { cached = null; }, 120000);
  return set;
}

/** A Live Set from disk: refused on a network drive while the show streams, over 256 MB, or when it is not one. */
export async function readAlsPath(path: string): Promise<AlsSet> {
  await refuseSlowDrive(path);
  const st = await fs().stat(path);
  if (!st.exists || !st.isFile) throw new Error(`there is no file at ${path}`);
  if (st.size > MAX_BYTES) throw new AlsFileError('A6', `it is ${(st.size / 1048576).toFixed(1)} MB — a Live Set is never that large (256 MB at most)`);
  const key = `${path}|${st.size}|${st.mtimeMs}`;
  if (cached?.key === key) return keep(key, cached.set);
  let bytes: Uint8Array;
  try { bytes = await fs().readBinary(path); } catch (e) {
    if (/not a data file/i.test((e as Error).message)) throw new AlsFileError('A7', 'this StruKture cannot read a .als from disk — drop the file on the song\'s row in SET LIST instead');
    throw e;
  }
  return keep(key, parseAls(await alsText(bytes)));
}

/** A dropped or browser-picked Live Set. */
export async function readAlsFile(f: File): Promise<AlsSet> {
  if (f.size > MAX_BYTES) throw new AlsFileError('A6', `it is ${(f.size / 1048576).toFixed(1)} MB — a Live Set is never that large (256 MB at most)`);
  return parseAls(await alsText(new Uint8Array(await f.arrayBuffer())));
}

// ---------- the song ----------

function songById(id: string): { song: Song; index: number } {
  const songs = useApp.getState().songs;
  const index = songs.findIndex((x) => x.id === id);
  if (index < 0) throw new Error(`no song "${id}" in the set list`);
  return { song: songs[index], index };
}

/** the reason this song cannot take an import now, or null */
export function abletonRefusal(songId: string, o: { whilePlaying?: boolean; by?: AlsBy } = {}): string | null {
  const { song } = songById(songId);
  if (E.songId !== songId || !E.A) return `"${song.name}" is not the active song — ${o.by === 'mcp' ? 'activate_song first' : 'load it in SET LIST first'} (its analysis places the sections, the notes and the lanes)`;
  if (isPlayingSong(songId) && !o.whilePlaying) return `"${song.name}" is the song that is playing — stop first; its grid, cues and lanes do not change mid-song`;
  const held = heldBackFor(songId);
  if (held.length) return `${heldBackWhy(held)} — make it readable, then import again`;
  return null;
}

const tcStartPref = () => {
  const v = usePrefs.getState().abletonTcStart;
  return typeof v === 'string' && /^\d{2}:\d{2}:\d{2}:\d{2}$/.test(v) ? v : DEFAULT_TC_START;
};

/** [0.56.0] the parts an import takes unless told otherwise: all of them — but a song cut elsewhere than a locator (a
 *  typed bar, or where FIND IN SET heard it) keeps its own TC offset (a timecode file's, read from its LTC) */
export const defaultParts = (startBeat: number | null | undefined): AlsPart[] => (startBeat != null ? ALS_PARTS.filter((p) => p !== 'tc') : [...ALS_PARTS]);

/**
 * What an import takes unless told otherwise: the locator the song's name matches (or `startBeat`, a beat of the set
 * [0.56.0]), every part (but TC OFFSET for a start at a beat), the LTC starting at 01:00:00:00 (or what was typed last),
 * the set's sections track — or the sections of set-list songs from the set, where it has no section clips in the song
 * [0.56.0] — and every track with notes or automation in the song.
 */
export function defaultChoice(set: AlsSet, song: Pick<Song, 'name' | 'dur'> & { id?: string }, locatorId?: string | null, o: { startBeat?: number | null; sources?: readonly SectionSource[] } = {}): AlsChoice & { matched: ReturnType<typeof matchLocator> } {
  const matched = matchLocator(set.locators, song.name);
  const loc = (locatorId && set.locators.find((l) => l.id === locatorId)) || matched.locator || null;
  const startBeat = o.startBeat != null && Number.isFinite(o.startBeat) ? o.startBeat : null;
  const track = sectionTrackOf(set);
  const base = { locatorId: loc?.id ?? '', startBeat, parts: defaultParts(startBeat), tcStart: tcStartPref(), sectionsTrackId: track?.id ?? null, sectionsFrom: 'clips' as 'clips' | 'songs', noteTrackIds: [] as string[], autoTrackIds: [] as string[], matched };
  if ((!loc && startBeat == null) || !(song.dur && song.dur > 0)) return base;
  const st = stretchFor(set, alsClock(set.tempo), base, song.dur);
  const tracks = tracksInStretch(set, st);
  // (a song at its locator keeps the set's clips unless told otherwise: the set-list songs are offered, not taken)
  return { ...base, sectionsFrom: startBeat != null ? defaultSectionsFrom(track, st, o.sources ?? [], song.id) : 'clips', noteTrackIds: tracks.filter((t) => t.notes > 0).map((t) => t.id), autoTrackIds: tracks.filter((t) => t.envelopes > 0).map((t) => t.id) };
}

// ---------- set-list songs from the same set [0.56.0] ----------

/** the folder IMPORT A LIVE SET renders a set's songs into (0.54.0): <home>/Live Sets/<set> */
export function liveSetFolder(fileName: string): string {
  const home = usePrefs.getState().home;
  return home ? join(join(home, 'Live Sets'), safeFileName(fileName.replace(/\.als$/i, ''), 'Live Set')) : '';
}
const samePath = (a: string, b: string) => a.replace(/[\\/]+/g, '/').toLowerCase() === b.replace(/[\\/]+/g, '/').toLowerCase();
const inFolder = (path: string, folder: string) => !!folder && !!path && samePath(path.replace(/[\\/][^\\/]*$/, ''), folder);

/**
 * Where a set-list song sits in this set, when it came from it: the origin an import (0.56.0 on) kept with it — from this
 * set (the same clips where they are: a copy with locators added is the same set — or the same file name) — or, for a song brought
 * in before, the locator its name is when IMPORT A LIVE SET rendered it into the set's folder, or when it took an
 * import from the set (it has cues from it).
 */
export function originIn(set: AlsSet, fileName: string, song: Pick<Song, 'id' | 'name' | 'source'>): { startBeat: number; atLocator: boolean } | null {
  const d = songDataFor(song.id);
  if (d.ableton) return originInSet(d.ableton, set, fileName) ? { startBeat: d.ableton.startBeat, atLocator: d.ableton.at === 'locator' } : null;
  const m = matchLocator(set.locators, song.name);
  if (!m.locator) return null;
  const rendered = inFolder(song.source, liveSetFolder(fileName));
  const imported = m.how === 'name' && d.cues.some((c) => c.src?.kind === 'ableton');
  return rendered || imported ? { startBeat: m.locator.beat, atLocator: true } : null;
}

/**
 * [0.56.0] The set-list songs from this set, with their sections (a song not loaded this session: its cached
 * analysis's) — for SECTIONS from set-list songs.
 */
export async function sectionSourcesFor(set: AlsSet, fileName: string): Promise<SectionSource[]> {
  const clock = alsClock(set.tempo);
  const out: SectionSource[] = [];
  for (const song of useApp.getState().songs) {
    const at = originIn(set, fileName, song);
    if (!at) continue;
    const d = songDataFor(song.id);
    const active = song.id === E.songId && !!E.A;
    let sections = (active ? E.A!.sections : null) ?? d.sections ?? d.analysis?.sections ?? null;
    const dur = (active ? E.A!.dur : null) ?? song.dur ?? d.analysis?.dur ?? d.buffer?.duration ?? null;
    if (!sections?.length) {
      const entry = songEntry(song.id);
      const A = entry ? await readAnalysisCache(entry).catch(() => null) : null;
      sections = A?.sections ?? null;
    }
    if (!sections?.length || !(dur && dur > 0)) continue;
    out.push({ songId: song.id, name: song.name, startSec: clock.sec(at.startBeat), dur, atLocator: at.atLocator, sections: sections.map((x) => ({ ...x })) });
  }
  return out;
}

function songInput(songId: string, sources?: readonly SectionSource[]) {
  const { song } = songById(songId);
  const d = songDataFor(songId);
  const active = songId === E.songId && !!E.A;
  const A = active ? E.A : d.analysis;
  const dur = A?.dur ?? song.dur ?? d.buffer?.duration;
  if (dur == null || !(dur > 0)) throw new AlsFileError('A8', `"${song.name}" is not decoded yet, so its length is not known — wait for LOADING… to clear in SET LIST`);
  return {
    song,
    input: {
      dur, fps: useSettings.getState().set.fps, A: A ?? null,
      cues: active ? E.cues : d.cues, sectionsEdited: !!d.sectionsEdited,
      timing: { beatDur: A?.beatDur ?? 0.5, ...(A?.tempoMap?.length ? { tempoMap: A.tempoMap } : d.tempoMap?.length ? { tempoMap: d.tempoMap } : {}) },
      newId: () => newParamId('cue'),
      sectionSources: sources ?? [],
      songId,
    },
  };
}

export function planFor(set: AlsSet, songId: string, choice: AlsChoice, sources?: readonly SectionSource[]): AlsPlan {
  const { input } = songInput(songId, sources);
  return planAbletonImport(set, choice, input);
}

// ---------- the summary (dialog, LOG, MCP) ----------

/** what a plan would do, part by part, in the LOG's words — and the counts get_ableton_set and import_ableton return */
export function planSummary(plan: AlsPlan, choice: AlsChoice, songId: string, set?: AlsSet) {
  const { song } = songById(songId);
  const d = songDataFor(songId);
  const st = plan.stretch;
  return {
    // [0.56.0] the start: a locator, or a beat of the set (a typed bar, or where FIND IN SET heard it)
    start: { at: choice.startBeat != null ? 'beat' as const : 'locator' as const, label: st.label, ...(set && { bar: liveBarBeat(set, st.startBeat) }), setSec: Number(st.startSec.toFixed(3)), beat: Number(st.startBeat.toFixed(6)) },
    locator: st.locator ? { id: st.locator.id, name: st.locator.name, setSec: Number(st.startSec.toFixed(3)), beat: st.startBeat } : null,
    next: st.next ? { name: st.next.name, afterSec: Number(st.next.sec.toFixed(3)) } : null,
    tempo: plan.tempo ? { ranges: plan.tempo.map?.length ?? 0, bpm: Number(plan.tempo.bpm.toFixed(3)), ramps: plan.tempo.ramps, why: plan.tempo.why } : null,
    sections: plan.sections ? { from: choice.sectionsFrom ?? 'clips', count: plan.sections.sections?.length ?? 0, fromClips: plan.sections.regions, joined: plan.sections.joined, gaps: plan.sections.gaps, why: plan.sections.why, track: choice.sectionsTrackId, ...(plan.sections.from && { songs: plan.sections.from }) } : null,
    cues: plan.cues ? { added: plan.cues.added, updated: plan.cues.updated, unchanged: plan.cues.unchanged, removed: plan.cues.removed, keptUser: plan.cues.keptUser, alreadyHere: plan.cues.alreadyHere, locators: plan.cues.marks } : null,
    tcOffset: plan.tcOffset ? { now: song.tcOffset, would: plan.tcOffset, ltcStart: choice.tcStart } : null,
    notes: plan.notes ? plan.notes.map((l) => ({ lane: l.name, notes: l.notes.length })) : null,
    automation: plan.automation ? { lanes: plan.automation.lanes.map((l) => ({ lane: l.name, keys: l.keys.length, again: d.kfTracks.some((t) => t.fromLive === l.fromLive) || (songId === E.songId && E.kfTracks.some((t) => t.fromLive === l.fromLive)) })), flat: plan.automation.flat } : null,
    notesOut: plan.notesOut,
  };
}

/** get_ableton_set: the set, and for a song what an import would do (nothing changed, no song loaded) */
export async function previewAbleton(path: string, songId: string | null, o: { locator?: string | null; startBeat?: number | null; found?: FindResult | null } = {}) {
  const set = await readAlsPath(path);
  const clock = alsClock(set.tempo);
  const out: Record<string, unknown> = {
    file: basename(path), creator: set.creator, version: set.version,
    meter: `${set.meter.num}/${set.meter.den}`, tempoPoints: set.tempo.length, tempoRamps: clock.ramps.length,
    locators: locatorsInOrder(set).map((l) => ({ id: l.id, name: l.name, beat: l.beat, setSec: Number(clock.sec(l.beat).toFixed(3)), bpm: Number(clock.bpm(l.beat + 1e-9).toFixed(3)) })),
    tracks: set.tracks.map((t) => ({ id: t.id, name: t.name, kind: t.kind, clips: t.midiClips.length + t.audioClips.length, envelopes: t.envelopes.length })),
    notes: set.notes,
  };
  if (!songId) return out;
  const { song } = songById(songId);
  const startBeat = o.found ? o.found.startBeat : o.startBeat ?? null;
  const sources = await sectionSourcesFor(set, basename(path));
  const choice = defaultChoice(set, song, o.locator ?? null, { startBeat, sources });
  out.song = { id: songId, name: song.name, active: songId === E.songId, matched: choice.matched.locator?.name ?? null, tied: choice.matched.tied.map((l) => ({ id: l.id, name: l.name })) };
  if (o.found) out.found = o.found;
  if (!choice.locatorId && choice.startBeat == null) { out.wouldImport = null; out.why = choice.matched.tied.length > 1 ? `${choice.matched.tied.length} locators fit "${song.name}" as well — name one (locator), give startBeat / startSec, or find: true` : `no locator's name matches "${song.name}" — name one (locator), give startBeat / startSec, or find: true`; return out; }
  let plan: AlsPlan;
  try { plan = planFor(set, songId, choice, sources); } catch (e) { out.wouldImport = null; out.why = (e as Error).message; return out; }
  out.tracksInSong = tracksInStretch(set, plan.stretch);
  out.setListSongs = sources.map((x) => ({ song: x.name, setSec: Number(x.startSec.toFixed(3)), sections: x.sections.length, atLocator: x.atLocator }));
  out.choice = { locator: choice.startBeat == null ? choice.locatorId : null, startBeat: choice.startBeat, parts: choice.parts, tcStart: choice.tcStart, sectionsFrom: choice.sectionsFrom, sectionsTrack: choice.sectionsTrackId, noteTracks: choice.noteTrackIds, automationTracks: choice.autoTrackIds };
  out.wouldImport = planSummary(plan, choice, songId, set);
  const refusal = abletonRefusal(songId, { by: 'mcp' });
  if (refusal) out.refusal = `import_ableton would refuse: ${refusal}`;
  return out;
}

/**
 * The LTC's start as typed: HH:MM:SS:FF (":" or ";", one or two digits each) or eight digits, a frame the frame rate
 * of Settings › TIMECODE has — anything else is no timecode (normalizeTc would read "soon" as 00:00:00:00).
 */
export function ltcStartOf(raw: string, fps: string | undefined): { ok: true; tc: string } | { ok: false; why: string } {
  const s = String(raw ?? '').trim();
  if (!/^\d{1,2}[:;.]\d{1,2}[:;.]\d{1,2}[:;.]\d{1,2}$/.test(s) && !/^\d{8}$/.test(s)) return { ok: false, why: `"${s}" is not a timecode — the LTC's start reads HH:MM:SS:FF` };
  const tc = normalizeTc(s.replace(/\./g, ':').replace(/^(\d)(?=[:;])/, '0$1').replace(/([:;])(\d)(?=[:;]|$)/g, '$10$2'));
  const r = parseTc(tc, fps);
  if (!r.ok) return { ok: false, why: `"${s}" is not a timecode at ${tcFps(fps).sel} fps — ${r.reason}` };
  return { ok: true, tc };
}

// ---------- applying ----------

export interface AbletonImportResult {
  songId: string; song: string; file: string; changed: boolean;
  summary: ReturnType<typeof planSummary>;
  firstCueId: string | null;
  firstLaneId: string | null;
  lines: string[];
}

let busy = false;

/** the KEYFRAMES group a Live track's lanes go in (LIVE SET › <track>), made when it is not there */
function liveGroup(groups: KfGroup[], track: string): { groups: KfGroup[]; id: string } {
  let top = groups.find((g) => !g.parent && g.name === LIVE_GROUP);
  let next = groups;
  if (!top) { top = { id: newGroupId(), name: LIVE_GROUP, color: '#7dd8ff' }; next = [...next, top]; }
  let sub = next.find((g) => g.parent === top!.id && g.name === track);
  if (!sub) { sub = { id: newGroupId(), name: track, color: '#a8aec0', parent: top.id }; next = [...next, sub]; }
  return { groups: next, id: sub.id };
}

/**
 * Bring a Live Set into the active song (one undo step, one LOG line under `ableton`). A refusal is one warn line and a
 * thrown error with the plain reason.
 */
export function importAbleton(set: AlsSet, songId: string, choice: AlsChoice, o: { by?: AlsBy; fileName?: string; whilePlaying?: boolean; sources?: readonly SectionSource[]; found?: FindResult | null } = {}): AbletonImportResult {
  const file = o.fileName ?? 'the Live Set';
  const song0 = useApp.getState().songs.find((s) => s.id === songId) ?? null;
  const refuse = (why: string, code = 'A9'): never => {
    log('warn', 'ableton', `${song0 ? `"${song0.name}" · ` : ''}${file} not imported — ${why}${mcpTag(o.by)}`);
    throw new AlsFileError(code, why);
  };
  if (busy) refuse('an Ableton import is already running', 'busy');
  const why = abletonRefusal(songId, o);
  if (why) refuse(why, 'A10');
  if (!choice.locatorId && choice.startBeat == null) refuse('no start is chosen — pick the locator the song starts at, type a bar, or FIND IN SET', 'A11');
  if (!choice.parts.length) refuse('no part is ticked — tick what the song should take from the set', 'A12');
  let tc = choice.tcStart;
  if (choice.parts.includes('tc')) {
    const ok = ltcStartOf(choice.tcStart, useSettings.getState().set.fps);
    if (!ok.ok) refuse(ok.why, 'A13');
    else tc = ok.tc;
  }
  busy = true;
  try {
    const { song, index } = songById(songId);
    const c: AlsChoice = { ...choice, tcStart: tc };
    let plan: AlsPlan;
    try { plan = planFor(set, songId, c, o.sources); } catch (e) { return refuse((e as Error).message); }
    // what it would do, said before it does it (a lane "again" is one an earlier import made)
    const summary = planSummary(plan, c, songId, set);
    const A = E.A!;
    const d = songDataFor(songId);
    const lines: string[] = [];
    // [0.56.0] where FIND IN SET heard it, when it did
    const heard = o.found && c.startBeat != null && Math.abs(o.found.startBeat - c.startBeat) < 1e-6 ? `, found by ear (${o.found.verdict.toUpperCase()}, match ${o.found.peak.toFixed(2)}, ${o.found.agree} of ${o.found.windows} windows${o.found.snapped ? ', on the beat' : ''})` : '';
    const parts: string[] = [`"${song.name}" · from ${file} · ${plan.stretch.label} at ${fmt(plan.stretch.startSec)} in the set${heard}`];
    let changedAny = false;
    let firstLaneId: string | null = null;
    let firstCueId: string | null = null;
    let tcChanged = false;
    // (the step carries the TC offset too: one Ctrl+Z puts back everything the import changed)
    // (and where the song sits in the set [0.56.0]: Ctrl+Z puts back where it sat before)
    pushUndo({ label: `Ableton import "${file}"`, tcOffset: !!plan.tcOffset, abletonOrigin: true });
    const step = undoTop();
    try {

    // tempo — first: the notes and keys below are on the map the song has once it is in
    if (plan.tempo) {
      if (plan.tempo.map) {
        const before = JSON.stringify(A.tempoMap ?? null);
        if (before !== JSON.stringify(plan.tempo.map)) { retimeActiveSong(plan.tempo.map); changedAny = true; }
        parts.push(`tempo ${plural(plan.tempo.map.length, 'range')} from ${Number(plan.tempo.bpm.toFixed(2))} BPM`);
        lines.push(...plan.tempo.notes);
      } else parts.push(`tempo left — ${plan.tempo.why}`);
    }

    // sections
    if (plan.sections) {
      const secs = plan.sections.sections;
      if (secs) {
        const now = A.sections;
        if (JSON.stringify(now) !== JSON.stringify(secs)) {
          A.sections.length = 0; A.sections.push(...secs.map((s) => ({ ...s })));
          d.sections = A.sections; d.sectionsEdited = true;
          refreshSections();
          changedAny = true;
        }
        const fromSongs = plan.sections.from?.length ? `the set-list songs from the set (${plan.sections.from.map((x) => `${x.name} ${x.count}`).join(', ')})` : null;
        parts.push(`${plural(secs.length, 'section')} from ${fromSongs ?? plural(plan.sections.regions, 'clip')}${plan.sections.joined ? ` (${plan.sections.joined} back-to-back clip${plan.sections.joined === 1 ? '' : 's'} of one name joined)` : ''}${plan.sections.gaps ? `, ${plan.sections.gaps} GAP` : ''}`);
      } else parts.push(`sections left — ${plan.sections.why}`);
    }

    // cues
    if (plan.cues) {
      const p = plan.cues;
      const current = new Set(E.cues);
      const cueChange = p.cues.length !== current.size || p.cues.some((x) => !current.has(x));
      if (cueChange) {
        d.cues = p.cues; E.cues = p.cues;
        for (const rid of p.removedIds) useApp.getState().closeCueCard(rid);
        if (E.cueSel && p.removedIds.includes(E.cueSel)) E.cueSel = null;
        bumpCues();
        useCues.setState((s) => ({ rev: s.rev + 1 }));
        changedAny = true;
        firstCueId = p.firstChangedId;
      }
      const n = p.added + p.updated + p.unchanged;
      const inner = [p.added && `${p.added} new`, p.updated && `${p.updated} updated`, p.removed && `${p.removed} removed`, p.unchanged && `${p.unchanged} as they were`].filter(Boolean);
      parts.push(n || p.removed ? `${plural(n, 'cue')} from locators${inner.length ? ` (${inner.join(', ')})` : ''}${p.keptUser ? `, ${p.keptUser} of yours kept` : ''}${p.alreadyHere ? `, ${p.alreadyHere} already here` : ''}` : 'no other locator inside the song');
    }

    // SIGNAL NOTES
    if (plan.notes) {
      let notes: SigNote[] = E.notes.map((x) => x);
      const tb = A.totalBeats;
      let made = 0, skipped = 0;
      const per: string[] = [];
      plan.notes.forEach((lane, li) => {
        let idx = E.lanes.findIndex((l) => l.name.toLowerCase() === lane.name.toLowerCase());
        if (idx < 0) { E.lanes.push({ name: lane.name, color: LANE_COLOURS[li % LANE_COLOURS.length] }); idx = E.lanes.length - 1; changedAny = true; }
        // the notes an import made on the lane before go; notes placed by hand stay
        notes = notes.filter((x) => !(x.lane === idx && x.auto));
        const laneNotes = notes.filter((x) => x.lane === idx);
        let count = 0;
        lane.notes.forEach((nt, i) => {
          if (nt.start < 0 || nt.start >= tb) { skipped++; return; }
          const gap = i + 1 < lane.notes.length ? lane.notes[i + 1].start - nt.start : Infinity;
          const dur = Math.min(fitDur(nt.full, gap), Math.max(1 / 64, tb - nt.start));
          const start = snLegal(idx, '', nt.start, dur, laneNotes, tb);
          if (Math.abs(start - nt.start) > dur) { skipped++; return; }
          const sn: SigNote = { id: newNoteId(), lane: idx, start: Math.round(start * 1000) / 1000, dur: Math.round(dur * 1000) / 1000, label: nt.label, velocity: nt.velocity, curve: LINEAR_NOTE_CURVE, kf: linearNoteKf(), auto: true };
          notes.push(sn); laneNotes.push(sn); made++; count++;
        });
        per.push(`${lane.name} ${count}`);
      });
      // the same notes in another order are no change (the lanes' notes were taken out and put back)
      const sig = (list: SigNote[]) => list.map((x) => JSON.stringify([x.lane, x.start, x.dur, x.label, x.velocity, !!x.auto])).sort().join('|');
      if (sig(E.notes) !== sig(notes)) { setNotes(notes); changedAny = true; }
      bumpNotes();
      parts.push(plan.notes.length ? `${plural(made, 'note')} on ${plural(plan.notes.length, `${LIVE_LANE_PREFIX} lane`)}${skipped ? ` (${skipped} skipped: past the end, or a note you placed in the way)` : ''}` : 'no notes in the song on the tracks chosen');
      if (per.length) lines.push(`SIGNAL NOTES: ${per.join(' · ')}`);
    }

    // KEYFRAMES lanes
    if (plan.automation) {
      let made = 0, replaced = 0, locked = 0;
      let groups = E.kfGroups;
      const taken = new Set(E.kfTracks.map((t) => t.name.trim().toLowerCase()));
      const per: string[] = [];
      plan.automation.lanes.forEach((l, li) => {
        const tr = E.kfTracks.find((t) => t.fromLive === l.fromLive);
        if (tr) {
          if (laneLocked(tr.id)) { locked++; return; }
          if (JSON.stringify(tr.keys) !== JSON.stringify(l.keys)) { tr.keys = l.keys.map((k) => [...k] as typeof k); replaced++; changedAny = true; }
          firstLaneId ??= tr.id;
          per.push(`${tr.name} (${l.keys.length} keys, again)`);
          return;
        }
        let name = l.name, seq = 2;
        while (taken.has(name.trim().toLowerCase())) name = `${l.name} ${seq++}`;
        taken.add(name.trim().toLowerCase());
        const g = liveGroup(groups, l.track);
        groups = g.groups;
        const nt: KfTrack = { id: newTrackId(), name, addr: '', color: LANE_COLOURS[li % LANE_COLOURS.length], smooth: false, keys: l.keys.map((k) => [...k] as typeof k), fromLive: l.fromLive, group: g.id };
        E.kfTracks.push(nt);
        firstLaneId ??= nt.id;
        made++; changedAny = true;
        per.push(`${name} (${l.keys.length} keys)`);
      });
      if (groups !== E.kfGroups) setKfGroups(groups, false);
      bumpKeyframes();
      const n = plan.automation.lanes.length;
      parts.push(n ? `${plural(n - locked, 'KEYFRAMES lane')} (${made} new${replaced ? `, ${replaced} updated` : ''}) in ${LIVE_GROUP}${locked ? ` — ${locked} in a LOCKED group left as ${locked === 1 ? 'it is' : 'they are'}` : ''}` : 'no automation that changes in the song on the tracks chosen');
      if (plan.automation.flat) lines.push(`${plural(plan.automation.flat, 'envelope')} ${plan.automation.flat === 1 ? 'holds' : 'hold'} one value all through the song — left out`);
      if (per.length) lines.push(`KEYFRAMES: ${per.join(' · ')}`);
    }

    // the TC offset, in the same step
    if (plan.tcOffset) {
      if (song.tcOffset !== plan.tcOffset) { useApp.getState().setSongTcOffset(index, plan.tcOffset); tcChanged = true; changedAny = true; }
      parts.push(`TC offset ${plan.tcOffset}${tcChanged ? ` (was ${song.tcOffset})` : ' (as it was)'} — the LTC from ${tc} at the set's 0:00`);
    }

    } catch (e) {
      // an edit that stopped half way puts the song back the way its step found it (and leaves nothing to redo)
      rollbackLastUndo(step);
      log('error', 'ableton', `"${song.name}" · ${file} could not be imported — ${(e as Error).message}${mcpTag(o.by)}`);
      throw e;
    }
    if (plan.tcOffset) setAbletonTcStart(tc);
    lines.push(...plan.notesOut);
    // [0.56.0] where the song sits in the set, kept with it: a later import lays its sections on the set's timeline
    const origin: AbletonOrigin = { set: file, sig: setSignature(set), startBeat: Number(plan.stretch.startBeat.toFixed(6)), startSec: Number(plan.stretch.startSec.toFixed(6)), at: c.startBeat == null ? 'locator' : 'beat', ...(plan.stretch.locator && { locator: plan.stretch.locator.name }) };
    const originChanged = JSON.stringify(d.ableton ?? null) !== JSON.stringify(origin);
    d.ableton = origin;

    if (!changedAny) {
      discardLastUndo();
      if (originChanged) { markProjectDirty('song'); scheduleSongRecordWrite(songId); }
      const text = [...parts.slice(0, 1), 'nothing changed — the song already has all of it', ...parts.slice(1)].join(' · ') + mcpTag(o.by);
      log('info', 'ableton', text, lines.join(' · ') || undefined);
      return { songId, song: song.name, file, changed: false, summary, firstCueId: null, firstLaneId, lines };
    }
    markProjectDirty('song');
    scheduleSongRecordWrite(songId);
    parts.push('Ctrl+Z undoes it');
    log(plan.notesOut.length || plan.tempo?.why || plan.sections?.why ? 'warn' : 'info', 'ableton', parts.join(' · ') + mcpTag(o.by), lines.join(' · ') || undefined);
    return { songId, song: song.name, file, changed: true, summary, firstCueId, firstLaneId, lines };
  } finally { busy = false; }
}

/** import_ableton: a Live Set on disk into the active song. */
export async function importAbletonPath(path: string, songId: string, choice: Partial<AlsChoice>, o: { by?: AlsBy; whilePlaying?: boolean; find?: boolean } = {}): Promise<AbletonImportResult & { found?: FindResult }> {
  const name = basename(path);
  let set: AlsSet;
  try { set = await readAlsPath(path); } catch (e) {
    const song = useApp.getState().songs.find((s) => s.id === songId);
    log('warn', 'ableton', `${song ? `"${song.name}" · ` : ''}${name} not imported — ${(e as Error).message}${mcpTag(o.by)}`);
    throw e;
  }
  const { song } = songById(songId);
  // [0.56.0] find: FIND IN SET first — once the song could take the import (the listening takes a while); a WEAK match is
  // not imported (it may not be from this set at all)
  let found: FindResult | null = null;
  if (o.find) {
    const why = abletonRefusal(songId, o);
    if (why) { log('warn', 'ableton', `"${song.name}" · ${name} not imported — ${why}${mcpTag(o.by)}`); throw new AlsFileError('A10', why); }
    found = await findSongInSet(set, path, songId, { by: o.by });
    if (found.verdict === 'weak') {
      const weak = `FIND IN SET heard only a WEAK match at ${found.label} (match ${found.peak.toFixed(2)}, ${found.agree} of ${found.windows} windows) — not imported: check it by ear, or give startBeat / startSec`;
      log('warn', 'ableton', `"${song.name}" · ${name} not imported — ${weak}${mcpTag(o.by)}`);
      throw new AlsFileError('A15', weak);
    }
    choice = { ...choice, startBeat: found.startBeat };
  }
  const sources = await sectionSourcesFor(set, name);
  const base = defaultChoice(set, song, choice.locatorId ?? null, { startBeat: choice.startBeat ?? null, sources });
  if (!base.locatorId && !choice.locatorId && base.startBeat == null) {
    const why = base.matched.tied.length > 1
      ? `${base.matched.tied.length} locators fit "${song.name}" as well (${base.matched.tied.map((l) => `${l.name} · ${l.id}`).join(', ')}) — name the one it starts at, or give startBeat / startSec`
      : `no locator's name matches "${song.name}" — name the one it starts at (get_ableton_set lists them), give startBeat / startSec, or find it (get_ableton_set find: true)`;
    log('warn', 'ableton', `"${song.name}" · ${name} not imported — ${why}${mcpTag(o.by)}`);
    throw new AlsFileError('A11', why);
  }
  const { matched, ...rest } = base;
  void matched;
  const r = importAbleton(set, songId, { ...rest, ...Object.fromEntries(Object.entries(choice).filter(([, v]) => v !== undefined)) } as AlsChoice, { by: o.by, whilePlaying: o.whilePlaying, fileName: name, sources, found });
  return found ? { ...r, found } : r;
}

/**
 * [0.56.0] FIND IN SET for a set-list song: its music channel heard against the set's render (engine/abletonFindRun.ts).
 * The song must be decoded (the active song, or one loaded since the project opened).
 */
export async function findSongInSet(set: AlsSet, setPath: string, songId: string, o: { near?: string | null; onProgress?: (p: import('./abletonFindRun').FindProgress) => void; cancelled?: () => boolean; by?: AlsBy } = {}): Promise<FindResult> {
  const { song } = songById(songId);
  const d = songDataFor(songId);
  const buf = d.buffer;
  if (!buf || typeof buf.getChannelData !== 'function') throw new AlsFileError('A14', `"${song.name}" is not decoded yet — load it in SET LIST first (FIND IN SET listens to its music)`);
  const { findInSet, monoOf, describeFind } = await import('./abletonFindRun');
  try {
    const r = await findInSet(set, setPath, { name: song.name, audio: { pcm: monoOf(buf), sr: buf.sampleRate, dur: buf.duration } }, { near: o.near, onProgress: o.onProgress, cancelled: o.cancelled, setKey: `${setPath}|${setSignature(set)}|${tempoSignature(set)}` });
    log(r.verdict === 'weak' ? 'warn' : 'info', 'ableton', `"${song.name}" · found in ${basename(setPath)} at ${r.label}, ${fmt(r.startSec)} in the set — ${describeFind(r)}${r.snapped ? ` · on the beat (${r.snapMs} ms)` : ''} · heard ${fmt(r.heardSec)} of the set in ${(r.ms / 1000).toFixed(1)} s${mcpTag(o.by)}`, r.notes.join(' · ') || undefined);
    return r;
  } catch (e) {
    log('warn', 'ableton', `"${song.name}" · not found in ${basename(setPath)} — ${(e as Error).message}${mcpTag(o.by)}`);
    throw e;
  }
}
