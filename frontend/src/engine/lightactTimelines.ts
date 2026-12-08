/**
 * CREATE TIMELINES — LightAct timelines from the songs of the set list, each song's sections as the timeline's SECTIONS
 * (LightAct's cues) at their exact times, the song's TC offset as the first one's Start TC. Pure: the plan, the helper's
 * entries and the job; the store (lightactTimelinesStore.ts) connects them to the set list, the panel and the LOG.
 *
 * LightAct's sections run back to back from 0 to the timeline's end (measured on 4.16.5 saves), so each song section
 * becomes one that lasts until the next starts; a song whose first section starts later gets a Start section first.
 * The plan says per song what an export would do, before anything is written:
 *   - CREATE   no timeline carries the song yet: a new one in the chosen group, named like the song (its `_TC_hhmmssff`
 *              tail dropped), as long as the song;
 *   - UPDATE   the song's timeline exists (the one its bindings aim at, else the one that carries its name): StruKture's
 *              own sections there are kept, renamed / moved / resized in place (they keep their ids, OSC rows and
 *              colours), added or removed, and LightAct's untouched default `Section 1` is taken over; the timeline
 *              keeps its length;
 *   - SKIP / BLOCKED  by choice, or with the reason — a timeline with a section made by hand among them: the song's
 *              sections would move it, and it is never changed.
 * A second timeline for a song is never made: a new name that a timeline of the project already carries blocks.
 *
 * NEW TIMELINES FROM [0.60.0]: a new timeline is a copy of the project's template timeline (AUTO: the one named
 * "Template") — its tracks, its layers with every node, clip and setting, the layer connections between them — as
 * LightAct duplicates a timeline, with the song's name, length, sections and Start TC; or LightAct's blank timeline. A
 * layer as long as the template is made as long as the song; the template itself is never changed, nor a song's AUTO pick.
 *
 * The helper (scripts/lightact/la_timelines.py) is the authority: it checks the same rules against the saved project,
 * writes through the one transaction every export uses (verified backup, new project beside the original, receipt) and
 * reads the copy back before it is published. How LightAct stores a timeline and its sections is in ONE module there,
 * la_timeline_format.py, measured on LightAct 4.16.5; for another build the catalog says `timeline_format.writable:
 * false`, the plan is shown and nothing is written.
 */
import type { Section } from './analysis';
import type { ExportArtifacts, ExportErrorCode, LaCatalog, LaCue, LaLayerInfo, LaTimelineInfo } from './lightactTypes';
import { newJobId, type HelperError, type HelperProgress, type HelperRunner } from './lightactJob';

const BUNDLE_SCHEMA = 'strukture.lightact-curve-bundle.v1';
/** two sections whose starts are closer than this mark one moment: the later one (the one that plays) is the cue */
const SAME_MOMENT = 1e-3;

const TC_TAIL = /[_\s-]*tc[_\s-]*\d{6,8}.*$/i;
/**
 * A name as a key: the `_TC_hhmmssff` tail dropped, then letters and digits, lower case — FATHOM_TC_01450000, Fathom and
 * fathom! are one name. The helper's `la_timelines.name_key` is the same rule: a new timeline never shares a key with one
 * the project has.
 */
export const nameKey = (x: string): string => x.replace(TC_TAIL, '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const MAX_NAME = 200;
/** A name as the helper takes it, unchanged: no control characters (C0 or C1), one space between words, none at the ends, at most 200 characters. */
export function cleanName(x: string): string {
  return x.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
}

/** FATHOM_TC_01450000 ↔ "Fathom", BEND AND BREAK ↔ "Bend and Break": letters and digits only, the timecode tail dropped. One match, or none (`exclude`: timelines never matched, as the template). */
export function matchTimeline(catalog: LaCatalog, songName: string, exclude?: ReadonlySet<number>): { groupId: number; timelineId: number; name: string } | null {
  const want = nameKey(songName.replace(TC_TAIL, ''));
  if (!want) return null;
  const all = catalog.groups.flatMap((g) => g.timelines.map((t) => ({ groupId: g.id, timelineId: t.id, name: t.name, key: nameKey(t.name || '') }))).filter((t) => t.key && !exclude?.has(t.timelineId));
  const exact = all.filter((t) => t.key === want);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const loose = all.filter((t) => t.key.includes(want) || want.includes(t.key));
  return loose.length === 1 ? loose[0] : null;
}

/** The name a new timeline gets: the song's, without the `_TC_hhmmssff` tail (the timecode is not part of the song's name in LightAct). */
export function timelineNameFor(songName: string): string {
  return cleanName(songName.replace(TC_TAIL, '')) || cleanName(songName);
}

/** 83.25 → "1:23.250" */
export function cueClock(seconds: number): string {
  const ms = Math.round(Math.max(0, seconds) * 1000);
  const m = Math.floor(ms / 60000);
  return `${m}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export interface TimelineSong {
  id: string;
  name: string;
  /** the song's length in seconds (0 = not known yet) */
  durationSeconds: number;
  sections: readonly Section[];
  /** the timeline this song's EXPORT bindings for the project aim at, when it has some */
  boundTimelineId?: number | null;
  /** the song's TC offset as typed (HH:MM:SS:FF) and in seconds: the Start TC of its timeline's first section (0 = none) */
  tcOffset?: string;
  tcStartSeconds?: number;
  /** the TC offset is not one this writes (tcStartOf): the song is blocked with this reason */
  tcError?: string;
}

/**
 * A song's TC offset as its timeline's Start TC, in seconds — what LightAct holds (`OffsetStart`; 01:00:00:00 was 3600.0,
 * measured). Hours, minutes and seconds are exact; frames count at the project's nominal rate (only whole seconds were
 * measured in LightAct). A label outside a day, or with more frames than the rate has, is not written: an error says why.
 */
export function tcStartOf(label: string | undefined, nominalFps: number): { seconds: number; error?: string } {
  const text = (label ?? '').trim();
  if (!text) return { seconds: 0 };
  const m = /^(\d{1,2})[:;.](\d{2})[:;.](\d{2})[:;.](\d{2})$/.exec(text);
  if (!m) return { seconds: 0, error: `its TC offset "${text}" is not HH:MM:SS:FF` };
  const [h, mi, se, f] = m.slice(1).map(Number);
  if (h > 23 || mi > 59 || se > 59 || f >= nominalFps) return { seconds: 0, error: `its TC offset "${text}" is not a time of day at ${nominalFps} fps (hours 0–23, frames below ${nominalFps})` };
  return { seconds: h * 3600 + mi * 60 + se + f / nominalFps };
}

/** What the user picked for a song: AUTO (its bound timeline, else the one that carries its name, else a new one), NEW, a timeline by id, or SKIP. */
export type TimelineChoice = 'auto' | 'new' | 'skip' | number;

/** A LightAct section to write: where it starts, where the next one starts (or the timeline ends), its colour (0–1 RGB), and the song section's own start (none for the Start section) */
export interface WantedCue { name: string; seconds: number; end: number; color?: [number, number, number]; songSeconds?: number }
export interface PlannedCue extends WantedCue {
  /** add · update (StruKture's — or LightAct's default section it takes over — renamed, moved or resized) · keep (already right) */
  action: 'add' | 'update' | 'keep';
  cueId?: number;
  was?: { name: string; seconds: number; length: number };
  /** this is LightAct's untouched default `Section 1`, taken over as StruKture's first section */
  adopt?: boolean;
}

export interface SongTimelinePlan {
  songId: string;
  song: string;
  action: 'create' | 'update' | 'skip' | 'blocked';
  /** how the timeline was found: the song's bindings, its name, the user's pick, or none (a new one) */
  why: 'binding' | 'name' | 'choice' | 'new';
  groupId: number | null;
  timelineId: number | null;
  timelineName: string;
  /** the timeline's length: the song's for a new one, the timeline's own for an existing one (null when it was not read) */
  lengthSeconds: number | null;
  /** the Start TC written on the first section, in seconds (0 = none), and as typed */
  tcStartSeconds: number;
  tcOffset: string;
  cues: PlannedCue[];
  /** StruKture's sections there that no song section asks for any more */
  removed: LaCue[];
  /** sections made by hand on that timeline — never touched: a timeline that has any is BLOCKED (sections run back to back) */
  handCues: LaCue[];
  /** song sections that are not written, with why */
  dropped: { name: string; seconds: number; why: string }[];
  /** skip / blocked: why */
  reason?: string;
  notes: string[];
  /** NEW TIMELINES FROM: the template a new timeline is copied from (none: LightAct's blank timeline) */
  template?: { id: number; name: string } | null;
}

export interface TimelinesPlan {
  songs: SongTimelinePlan[];
  /** where new timelines go */
  groupId: number | null;
  /** the helper writes timelines into this project's build (LightAct's format was measured in it) */
  writable: boolean;
  formatNote: string | null;
  creates: number;
  updates: number;
  /** sections an export would add, change or remove */
  cueWrites: number;
  /** NEW TIMELINES FROM [0.60.0]: what new timelines are copied from (null: LightAct's blank timeline), a note about the pick, and why the picked one cannot be copied (new timelines are then blocked) */
  template: TimelineTemplate | null;
  templateNote: string | null;
  templateProblem: string | null;
}

/** What a new timeline is made from: AUTO (the one timeline named "Template", else LightAct's blank one), the blank timeline, or a timeline by id. */
export type TemplateChoice = 'auto' | 'blank' | number;
export interface TimelineTemplate { id: number; groupId: number; group: string; name: string; layers: LaLayerInfo[]; tracks: number; lengthSeconds: number | null }
/** the name AUTO looks for, as a key: Template, TEMPLATE, template */
export const TEMPLATE_KEY = 'template';

/**
 * The template a choice names — null for LightAct's blank timeline — with a note for the page; `problem` when the
 * timeline picked cannot be copied (the helper's `template_problem`, from the catalog): new timelines are then blocked.
 * AUTO falls back to the blank timeline, and says why, when there is no one timeline named Template it can copy.
 */
export function templateOf(catalog: LaCatalog, choice: TemplateChoice = 'auto'): { template: TimelineTemplate | null; note: string | null; problem: string | null } {
  if (choice === 'blank') return { template: null, note: null, problem: null };
  const infos = catalog.timelines ?? [];
  const as = (t: LaTimelineInfo): TimelineTemplate => ({ id: t.timeline_id, groupId: t.group_id, group: t.group, name: t.name, layers: t.layers ?? [], tracks: t.tracks ?? 0, lengthSeconds: t.length_seconds });
  if (typeof choice === 'number') {
    const t = infos.find((x) => x.timeline_id === choice);
    if (!t) return { template: null, note: null, problem: 'the template picked is not in this project any more — pick again' };
    if (t.template_problem) return { template: null, note: null, problem: `"${t.name}" cannot be copied as a template: ${t.template_problem}` };
    return { template: as(t), note: null, problem: null };
  }
  const named = infos.filter((t) => nameKey(t.name || '') === TEMPLATE_KEY);
  if (named.length > 1) return { template: null, note: `${named.length} timelines are named Template — pick one under NEW TIMELINES FROM; until then a new timeline is LightAct's blank one`, problem: null };
  if (!named.length) return { template: null, note: null, problem: null };
  if (named[0].template_problem) return { template: null, note: `"${named[0].name}" cannot be copied as a template: ${named[0].template_problem} — a new timeline is LightAct's blank one`, problem: null };
  return { template: as(named[0]), note: null, problem: null };
}

/**
 * How a copy holds the template's layers for a song `length` seconds long (the helper's rule, `template_layers`): a layer
 * from 0 to the template's end runs to the song's end, its keys stretched with it; any other keeps its place and length —
 * `pastEnd` when that runs beyond the song's end.
 */
export function templateLayers(t: TimelineTemplate, length: number, tolerance: TimeTolerance = () => 1e-6): { name: string; start: number; seconds: number; resized: boolean; pastEnd: boolean }[] {
  const whole = t.lengthSeconds ?? 0;
  return t.layers.map((l) => {
    const start = l.start ?? 0;
    const size = l.seconds ?? 0;
    const resized = l.start !== null && l.seconds !== null && Math.abs(start) <= tolerance(0) && Math.abs(size - whole) <= 2 * tolerance(whole);
    return { name: l.name, start, seconds: resized ? length : size, resized, pastEnd: !resized && start + size > length + tolerance(length) };
  });
}

/** `#rrggbb` → [r, g, b] in 0–1, as LightAct keeps a section's Color; undefined when it is not one */
export function colourOf(hex: string | undefined): [number, number, number] | undefined {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(hex ?? '');
  return m ? [parseInt(m[1], 16) / 255, parseInt(m[2], 16) / 255, parseInt(m[3], 16) / 255] : undefined;
}

/** The name of the section a timeline starts with when the song's first section starts later (the pickup before it). */
export const START_SECTION = 'Start';

/**
 * A song's sections as LightAct sections. LightAct's run back to back from 0 to the timeline's end (measured): each starts
 * where the one before ends. So: in time order, a name each, the later of two at one moment, none in the timeline's last
 * millisecond or after it; the first starts at 0 — a section within a millisecond of it IS at 0, one that starts later
 * gets a START section before it (the pickup), and a song with no sections gets one section, `whole`, over all of it.
 * Each section ends where the next one starts, the last at `end`.
 */
export function sectionCues(sections: readonly Section[], end: number, whole = START_SECTION): { cues: WantedCue[]; dropped: SongTimelinePlan['dropped'] } {
  const dropped: SongTimelinePlan['dropped'] = [];
  const named = sections.map((s, i) => ({ name: cleanName(s.name ?? '') || `Section ${i + 1}`, seconds: s.start, color: colourOf(s.color), i }))
    .filter((s) => Number.isFinite(s.seconds) && s.seconds >= 0)
    .sort((a, b) => a.seconds - b.seconds || a.i - b.i);
  const kept: { name: string; seconds: number; color?: [number, number, number]; songSeconds?: number }[] = [];
  for (const s of named) {
    const prev = kept[kept.length - 1];
    if (prev && s.seconds - prev.seconds < SAME_MOMENT) { dropped.push({ name: prev.name, seconds: prev.seconds, why: `starts with ${s.name} — the later section is the one` }); kept.pop(); }
    kept.push({ name: s.name, seconds: s.seconds, color: s.color, songSeconds: s.seconds });
  }
  const last = end - SAME_MOMENT;
  for (const c of kept) if (c.seconds >= last) dropped.push({ name: c.name, seconds: c.seconds, why: `after the timeline's end (${cueClock(end)})` });
  const inside = kept.filter((c) => c.seconds < last);
  if (inside.length && inside[0].seconds < SAME_MOMENT) inside[0] = { ...inside[0], seconds: 0 };
  else inside.unshift({ name: inside.length ? START_SECTION : cleanName(whole) || START_SECTION, seconds: 0, color: undefined });
  return { cues: inside.map((c, i) => ({ ...c, end: i + 1 < inside.length ? inside[i + 1].seconds : end })), dropped };
}

/** How far a stored time may lie from a section's start and still be it: the helper's rule (`la_timeline_format.time_tolerance`), from the catalog. */
export type TimeTolerance = (seconds: number) => number;
export const toleranceOf = (catalog: LaCatalog): TimeTolerance => {
  const t = catalog.timeline_format?.time_tolerance;
  return t ? (x) => t.absolute + t.relative * Math.abs(x) : () => 0;
};

/**
 * The helper's KEEP rule (`la_timeline_format.keep`), the same arithmetic: a section of StruKture's (not the default it
 * takes over) with the same name, its start within the tolerance of the song section's, its end within twice that of
 * where the next one starts, and the same Start TC on the first.
 */
export function keepsAsIs(c: LaCue, w: WantedCue, tcSeconds: number, first: boolean, tolerance: TimeTolerance): boolean {
  const mode = first && tcSeconds > 0 ? 1 : 0;
  const tc = mode ? tcSeconds : 0;
  return c.ours && c.name === w.name && Math.abs(c.seconds - w.seconds) <= tolerance(w.seconds) && Math.abs(c.seconds + c.length - w.end) <= 2 * tolerance(w.end)
    && c.tc_mode === mode && Math.abs(c.tc_seconds - tc) <= tolerance(tc);
}

/**
 * The song's sections against the timeline's: StruKture's own sections — and LightAct's untouched default `Section 1`,
 * taken over — are paired by name first (a section that moved keeps its id, its OSC row and its colour), then in time
 * order; the rest of them is removed; what is left is added. Sections made by hand are returned apart: the plan blocks
 * a timeline that has any.
 */
export function reconcileCues(wanted: readonly WantedCue[], existing: readonly LaCue[], o: { adoptable?: number | null; tcSeconds?: number; tolerance?: TimeTolerance } = {}): { cues: PlannedCue[]; removed: LaCue[]; hand: LaCue[] } {
  const tolerance = o.tolerance ?? (() => 0);
  const mine = (c: LaCue) => c.ours || c.id === o.adoptable;
  const hand = existing.filter((c) => !mine(c));
  const ours = existing.filter(mine).sort((a, b) => a.seconds - b.seconds);
  const out: PlannedCue[] = wanted.map((w) => ({ ...w, action: 'add' }));
  const free = new Set(ours.map((c) => c.id));
  const pair = (i: number, c: LaCue) => {
    free.delete(c.id);
    const p = out[i];
    const same = keepsAsIs(c, p, o.tcSeconds ?? 0, i === 0, tolerance);
    Object.assign(p, same ? { action: 'keep', cueId: c.id } : { action: 'update', cueId: c.id, was: { name: c.name, seconds: c.seconds, length: c.length }, ...(c.id === o.adoptable ? { adopt: true } : {}) });
    if (p.action !== 'add') delete p.color;                          // a section keeps its colour: only a new one takes the song's
  };
  out.forEach((p, i) => {
    const same = ours.filter((c) => free.has(c.id) && c.name === p.name).sort((a, b) => Math.abs(a.seconds - p.seconds) - Math.abs(b.seconds - p.seconds))[0];
    if (same) pair(i, same);
  });
  out.forEach((p, i) => {
    if (p.action !== 'add') return;
    const next = ours.find((c) => free.has(c.id));
    if (next) pair(i, next);
  });
  return { cues: out, removed: ours.filter((c) => free.has(c.id)), hand };
}

/** New timelines go into the group that holds most of the songs' existing timelines, else the project's first group. */
export function defaultGroup(catalog: LaCatalog, songs: readonly TimelineSong[]): number | null {
  const count = new Map<number, number>();
  for (const s of songs) {
    const hit = matchTimeline(catalog, s.name);
    if (hit) count.set(hit.groupId, (count.get(hit.groupId) ?? 0) + 1);
  }
  const best = [...count.entries()].sort((a, b) => b[1] - a[1])[0];
  return best ? best[0] : catalog.groups[0]?.id ?? null;
}

const timelineOf = (catalog: LaCatalog, id: number): { groupId: number; name: string } | null => {
  for (const g of catalog.groups) for (const t of g.timelines) if (t.id === id) return { groupId: g.id, name: t.name };
  return null;
};

export type Target = { id: number; groupId: number; name: string; why: SongTimelinePlan['why']; loose?: boolean };
export interface SongTarget { target: Target | null; reason?: string; skip?: boolean; fresh?: boolean }

/**
 * Which timeline each song goes to [0.59.12, CREATE TIMELINES' own rule, shared with TIMECODE & ORDER]: `asked` per song (a
 * pick, its bindings' timeline, the one timeline that carries its name, a loose match) and `owner` — the song a timeline two
 * songs ask for is given to.
 */
export function songTargets(catalog: LaCatalog, songs: readonly TimelineSong[], choices?: Readonly<Record<string, TimelineChoice>>, exclude?: ReadonlySet<number>): { asked: SongTarget[]; owner: Map<number, number>; all: { id: number; groupId: number; name: string; key: string }[] } {
  const all = catalog.groups.flatMap((g) => g.timelines.map((t) => ({ id: t.id, groupId: g.id, name: t.name, key: nameKey(t.name || '') })));
  // `exclude` (the template CREATE TIMELINES copies from) is never a song's AUTO timeline - only a pick names it
  const usable = exclude?.size ? all.filter((t) => !exclude.has(t.id)) : all;
  // 1. what each song asks for: a pick, its bindings' timeline, the one timeline that carries its name exactly (the
  //    `_TC_` tail dropped on both sides), else a loose match (one name inside the other: matchTimeline)
  const asked = songs.map((song): SongTarget => {
    const choice = choices?.[song.id] ?? 'auto';
    if (choice === 'skip') return { target: null, skip: true };
    if (choice === 'new') return { target: null, fresh: true };
    if (typeof choice === 'number') {
      const t = timelineOf(catalog, choice);
      return t ? { target: { id: choice, ...t, why: 'choice' } } : { target: null, reason: 'the timeline picked for it is not in this project any more — pick again' };
    }
    const bound = song.boundTimelineId && !exclude?.has(song.boundTimelineId) ? timelineOf(catalog, song.boundTimelineId) : null;
    if (bound) return { target: { id: song.boundTimelineId!, ...bound, why: 'binding' } };
    const key = nameKey(song.name);
    const exact = key ? usable.filter((t) => t.key === key) : [];
    if (exact.length > 1) return { target: null, reason: `${exact.length} timelines carry its name (${exact.map((t) => `"${t.name}"`).join(', ')}) — pick one` };
    if (exact.length === 1) return { target: { id: exact[0].id, groupId: exact[0].groupId, name: exact[0].name, why: 'name' } };
    const m = matchTimeline(catalog, song.name, exclude);
    return { target: m ? { id: m.timelineId, groupId: m.groupId, name: m.name, why: 'name', loose: true } : null };
  });
  // 2. who gets a timeline two songs ask for: a pick or a binding before an exact name, an exact name before a loose one,
  //    then set-list order. A loose match that loses makes its song a new timeline; anything else that loses is blocked.
  const rank = (t: Target) => (t.why === 'choice' || t.why === 'binding' ? 0 : t.loose ? 2 : 1);
  const owner = new Map<number, number>();
  asked.forEach((a, i) => { if (a.target) { const o2 = owner.get(a.target.id); if (o2 === undefined || rank(a.target) < rank(asked[o2].target!)) owner.set(a.target.id, i); } });
  return { asked, owner, all };
}

export function planTimelines(o: { catalog: LaCatalog; songs: readonly TimelineSong[]; choices?: Readonly<Record<string, TimelineChoice>>; groupId?: number | null; template?: TemplateChoice }): TimelinesPlan {
  const { catalog, songs } = o;
  const format = catalog.timeline_format;
  const tolerance = toleranceOf(catalog);
  const infos = new Map<number, LaTimelineInfo>((catalog.timelines ?? []).map((t) => [t.timeline_id, t]));
  // NEW TIMELINES FROM: new timelines are copies of the template, into its group unless another is picked
  const from = templateOf(catalog, o.template ?? 'auto');
  const template = from.template;
  const groupId = o.groupId !== undefined && o.groupId !== null && catalog.groups.some((g) => g.id === o.groupId) ? o.groupId
    : template && catalog.groups.some((g) => g.id === template.groupId) ? template.groupId : defaultGroup(catalog, songs);
  const { asked, owner, all } = songTargets(catalog, songs, o.choices, template ? new Set([template.id]) : undefined);
  const names = new Set(all.map((t) => t.key).filter(Boolean));

  const made = new Map<string, string>();
  const plans: SongTimelinePlan[] = [];
  songs.forEach((song, i) => {
    const a = asked[i];
    const tc = song.tcStartSeconds && song.tcStartSeconds > 0 ? song.tcStartSeconds : 0;
    const base: SongTimelinePlan = { songId: song.id, song: song.name, action: 'skip', why: 'new', groupId: null, timelineId: null, timelineName: '', lengthSeconds: null, tcStartSeconds: tc, tcOffset: tc ? song.tcOffset ?? '' : '', cues: [], removed: [], handCues: [], dropped: [], notes: [] };
    const blocked = (reason: string, extra: Partial<SongTimelinePlan> = {}) => { plans.push({ ...base, ...extra, action: 'blocked', reason }); };
    if (a.skip) { plans.push({ ...base, reason: 'left out' }); return; }
    if (a.reason) { blocked(a.reason); return; }
    if (song.tcError) { blocked(`${song.tcError} — fix it in the set list, or SKIP the song`); return; }
    let target = a.target;
    if (target && owner.get(target.id) !== i) {
      const first = songs[owner.get(target.id)!].name;
      if (!target.loose) { blocked(`${first} already goes into "${target.name}" — a timeline takes one song: pick another timeline for one of them`); return; }
      target = null;                                                     // "Fame" does not take INFAME from Infame
    }
    if (target) {
      const info = infos.get(target.id);
      const length = info?.length_seconds ?? null;
      const read = info?.cues ?? null;
      const where = { groupId: target.groupId, timelineId: target.id, timelineName: target.name, why: target.why, lengthSeconds: length };
      if (format?.measured && (read === null || length === null)) { blocked(`"${target.name}" does not store its ${length === null ? 'length' : 'sections'} the way LightAct's were measured — nothing is written to it`, where); return; }
      const notes: string[] = [];
      if (target.loose) notes.push(`"${target.name}" was found by part of its name — pick it to confirm, or NEW TIMELINE`);
      if (!song.sections.length) notes.push('the song has no sections yet — analyse it, or mark them in TIMELINE');
      const span = length ?? (song.durationSeconds > 0 ? song.durationSeconds : 1e9);
      const { cues, dropped } = sectionCues(song.sections, span, target.name);
      if (length !== null && song.durationSeconds > 0 && length + 1e-3 < song.durationSeconds) notes.push(`the timeline (${cueClock(length)}) is shorter than the song (${cueClock(song.durationSeconds)}): its length is not changed`);
      if (length !== null && length > song.durationSeconds + 1e-3 && song.durationSeconds > 0) notes.push(`the timeline (${cueClock(length)}) is longer than the song: its last section runs to the timeline's end`);
      if (read === null) notes.push('its sections are not read yet: every section is shown as a new one');
      const r = read ? reconcileCues(cues, read, { adoptable: info?.adoptable ?? null, tcSeconds: tc, tolerance }) : { cues: cues.map((c) => ({ ...c, action: 'add' as const })), removed: [], hand: [] };
      const takenOver = info?.adoptable != null ? read?.find((c) => c.id === info.adoptable) : undefined;
      if (takenOver && takenOver.tc_mode !== 0 && !(takenOver.tc_mode === 1 && tc > 0 && Math.abs(takenOver.tc_seconds - tc) <= tolerance(tc))) {
        blocked(`the Start TC on "${target.name}"'s Section 1 (${takenOver.tc_seconds} s) was set by hand and is not the song's (${tc ? `${tc} s` : 'none'}) — it is never replaced: change it in LightAct, or pick NEW TIMELINE`, { ...where, handCues: [takenOver] });
        return;
      }
      if (r.hand.length) {
        blocked(`"${target.name}" has sections made by hand (${r.hand.slice(0, 3).map((c) => c.name || '?').join(', ')}${r.hand.length > 3 ? ', …' : ''}). LightAct's sections run back to back, so the song's would move them — they are never changed: delete them in LightAct, or pick NEW TIMELINE`, { ...where, handCues: r.hand });
        return;
      }
      plans.push({ ...base, action: 'update', ...where, cues: r.cues, removed: r.removed, handCues: [], dropped, notes });
      return;
    }
    // a new timeline
    const name = timelineNameFor(song.name);
    const key = nameKey(name);
    if (!key) { blocked('its name has no letter or digit to name a timeline by'); return; }
    if (names.has(key)) { blocked(`a timeline named like "${name}" is already in the project — pick it (a second one is never made)`); return; }
    if (made.has(key)) { blocked(`${made.get(key)} would make a timeline of the same name — pick another for one of them`); return; }
    if (!(song.durationSeconds > 0)) { blocked('its length is not known yet — open the song once'); return; }
    if (groupId === null) { blocked('the project has no timeline group — make one in LightAct, save, and read it again'); return; }
    if (from.problem) { blocked(`NEW TIMELINES FROM: ${from.problem} — pick another, or LightAct's blank timeline`); return; }
    made.set(key, song.name);
    const { cues, dropped } = sectionCues(song.sections, song.durationSeconds, name);
    const notes = song.sections.length ? [] : ['the song has no sections yet — the timeline gets one section over the whole song'];
    if (template) {
      for (const l of templateLayers(template, song.durationSeconds, tolerance)) {
        if (l.pastEnd) notes.push(`the template's layer "${l.name}" (${cueClock(l.start)} → ${cueClock(l.start + l.seconds)}) runs past the song's end (${cueClock(song.durationSeconds)}) — it keeps its place and length`);
      }
    }
    plans.push({ ...base, action: 'create', why: 'new', groupId, timelineName: name, lengthSeconds: song.durationSeconds, cues: cues.map((c) => ({ ...c, action: 'add' })), dropped, notes,
      template: template ? { id: template.id, name: template.name } : null });
  });
  const writes = (p: SongTimelinePlan) => p.cues.filter((c) => c.action === 'add' || c.action === 'update').length + p.removed.length;
  return {
    songs: plans, groupId, writable: !!format?.writable, formatNote: format ? format.note : 'This helper does not read LightAct timelines.',
    creates: plans.filter((p) => p.action === 'create').length,
    updates: plans.filter((p) => p.action === 'update' && writes(p) > 0).length,
    cueWrites: plans.filter((p) => p.action === 'create' || p.action === 'update').reduce((n, p) => n + writes(p), 0),
    template, templateNote: from.note, templateProblem: from.problem,
  };
}

/** One song's part of the helper's bundle (`la_timelines`), or nothing when there is nothing to write for it. */
export interface TimelineEntry {
  song: string; song_id: string; action: 'create' | 'update'; group_id: number;
  name?: string; length_seconds?: number; timeline_id?: number; timeline_name?: string;
  /** the Start TC of the first section, in seconds (0 = none) */
  tc_start_seconds: number;
  cues: { name: string; seconds: number; cue_id?: number; color?: [number, number, number] }[];
  remove?: number[];
  /** NEW TIMELINES FROM: the timeline a new one is copied from, and the name it was read with */
  template_id?: number; template_name?: string;
}
export function timelineEntries(plan: TimelinesPlan): TimelineEntry[] {
  const out: TimelineEntry[] = [];
  for (const p of plan.songs) {
    const cues = p.cues.map((c) => ({ name: c.name, seconds: c.seconds, ...(c.cueId !== undefined ? { cue_id: c.cueId } : {}), ...(c.cueId === undefined && c.color ? { color: c.color } : {}) }));
    if (p.action === 'create') {
      out.push({ song: p.song, song_id: p.songId, action: 'create', group_id: p.groupId!, name: p.timelineName, length_seconds: p.lengthSeconds!, tc_start_seconds: p.tcStartSeconds, cues,
        ...(p.template ? { template_id: p.template.id, template_name: p.template.name } : {}) });
    }
    else if (p.action === 'update' && (p.cues.some((c) => c.action === 'add' || c.action === 'update') || p.removed.length)) {
      out.push({ song: p.song, song_id: p.songId, action: 'update', group_id: p.groupId!, timeline_id: p.timelineId!, timeline_name: p.timelineName, tc_start_seconds: p.tcStartSeconds, cues, remove: p.removed.map((c) => c.id) });
    }
  }
  return out;
}

// ---------- the job ----------

/** What the helper did to one timeline (its receipt's `timelines`). */
export interface HelperTimelineChange {
  action: 'create' | 'update'; song: string; song_id: string; group_id: number; timeline_id: number; name: string; length_seconds: number;
  /** the Start TC written on the first section (0 = none) */
  tc_start_seconds: number;
  cues: { name: string; seconds: number; stored_seconds: number; length_seconds: number; error_seconds: number; cue_id: number; osc_id: number; action: 'add' | 'update' | 'keep'; was?: { name: string; seconds: number; length: number }; color?: number[] }[];
  removed: { cue_id: number; name: string; seconds: number }[];
  /** LightAct's default section that was taken over, if one was */
  adopted: number | null;
  max_error_seconds: number;
  /** NEW TIMELINES FROM: the template it was copied from; its layers as the copy holds them, its tracks, objects and pins, and the layer connections copied with it */
  template_id?: number; template_name?: string; tracks?: number; objects?: number; pins?: number; connections?: number[];
  layers?: { name: string; start: number; seconds: number; resized: boolean; past_end: boolean }[];
}

export type TimelinesJobState = 'validating' | 'backing_up' | 'writing_copy' | 'complete' | 'failed' | 'stale' | 'cancelled' | 'recovery_required';

export interface TimelinesResult {
  state: TimelinesJobState;
  jobId: string;
  artifacts: ExportArtifacts | null;
  timelines: HelperTimelineChange[];
  /** the worst distance between a section's start and its cue's time as LightAct stores it, in seconds */
  maxErrorSeconds: number;
  /** the helper wrote exactly the plan: every timeline and cue the plan named, nothing else */
  asPlanned: boolean;
  error?: { code: ExportErrorCode; message: string; detail?: Record<string, unknown> };
}

interface HelperReport { job_id: string; source_path: string; source_sha256: string; backup_path: string; backup_sha256: string; output_path: string; output_sha256: string; package_path: string; package_sha256: string; native_keys_path: string; provenance_path: string; journal_path: string; report_path: string; timelines?: HelperTimelineChange[] }

/** Does the receipt say the helper did what was asked: each entry's timeline, every cue by name, its time within the stated error? */
export function receiptMatches(entries: readonly TimelineEntry[], done: readonly HelperTimelineChange[], tolerance: TimeTolerance = () => 0): boolean {
  if (entries.length !== done.length) return false;
  return entries.every((e, i) => {
    const d = done[i];
    if (d.action !== e.action || d.song_id !== e.song_id || (e.action === 'update' && d.timeline_id !== e.timeline_id) || (e.action === 'create' && d.name !== e.name)) return false;
    if (e.action === 'create' && (d.template_id ?? undefined) !== e.template_id) return false;
    if (d.cues.length !== e.cues.length || (e.remove ?? []).length !== d.removed.length || Math.abs(d.tc_start_seconds - e.tc_start_seconds) > tolerance(e.tc_start_seconds)) return false;
    // each section where it was asked, within what LightAct can hold of the time — never on the helper's own word for its error
    return e.cues.every((c, k) => d.cues[k].name === c.name && d.cues[k].seconds === c.seconds && Math.abs(d.cues[k].stored_seconds - c.seconds) <= tolerance(c.seconds)
      && d.cues[k].length_seconds > 0 && (c.cue_id === undefined || d.cues[k].cue_id === c.cue_id));
  });
}

export async function runTimelinesJob(o: { runner: HelperRunner; catalog: LaCatalog; plan: TimelinesPlan; appVersion: string; projectName: string; signal?: AbortSignal; onState?: (state: TimelinesJobState, progress: number, message: string) => void }): Promise<TimelinesResult> {
  const say = o.onState ?? (() => undefined);
  const jobId = newJobId();
  const result: TimelinesResult = { state: 'failed', jobId, artifacts: null, timelines: [], maxErrorSeconds: 0, asPlanned: false };
  const fail = (state: TimelinesJobState, code: ExportErrorCode, message: string, detail?: Record<string, unknown>): TimelinesResult => {
    Object.assign(result, { state, error: { code, message, detail } });
    say(state, 1, message);
    return result;
  };
  const entries = timelineEntries(o.plan);
  if (!entries.length) return fail('failed', 'INVALID_REQUEST', 'Nothing to write: every timeline already holds its song\'s sections.');
  if (!o.plan.writable) return fail('failed', 'UNMEASURED_FORMAT', o.plan.formatNote || 'LightAct\'s timeline format is not measured for this project\'s build.');
  const project = o.catalog.project_path;
  if (!project) return fail('failed', 'INVALID_REQUEST', 'The project was not read from a file.');
  const provenance = {
    generator: { app: 'StruKture', version: o.appVersion, feature: 'CREATE TIMELINES' }, project: o.projectName,
    template: o.plan.template ? { id: o.plan.template.id, name: o.plan.template.name } : null,
    songs: o.plan.songs.map((p) => ({ songId: p.songId, song: p.song, action: p.action, why: p.why, timeline: p.timelineName, timelineId: p.timelineId, tcStartSeconds: p.tcStartSeconds, sections: p.cues.length, removed: p.removed.length, handSections: p.handCues.map((c) => c.name), dropped: p.dropped, reason: p.reason ?? null })),
  };
  const files = { 'package.json': JSON.stringify({ schema: BUNDLE_SCHEMA, packages: [], timelines: entries }), 'provenance.json': JSON.stringify(provenance) };
  const stageOf = (s: string): TimelinesJobState => (s === 'backing_up' ? s : s === 'writing_copy' || s === 'complete' ? 'writing_copy' : 'validating');
  say('validating', 0.05, `${entries.length} timeline${entries.length === 1 ? '' : 's'} — checking against the project`);
  let report: HelperReport;
  try {
    report = await o.runner.run<HelperReport>({ command: 'export', project, package: { $file: 'package.json' }, provenance: { $file: 'provenance.json' }, job_id: jobId, expected_project_sha256: o.catalog.project_sha256 },
      { files, jobId, signal: o.signal, onProgress: (p: HelperProgress) => say(stageOf(p.stage), 0.05 + 0.9 * p.progress, p.message) });
  } catch (e) {
    const h = e as HelperError;
    const state: TimelinesJobState = h.code === 'CANCELLED' ? 'cancelled' : h.code === 'STALE_PROJECT' ? 'stale' : h.code === 'RECOVERY_REQUIRED' ? 'recovery_required' : 'failed';
    return fail(state, h.code ?? 'INTERNAL', h.message ?? String(e), h.detail);
  }
  result.artifacts = { jobId: report.job_id, sourcePath: report.source_path, sourceSha256: report.source_sha256, backupPath: report.backup_path, backupSha256: report.backup_sha256, outputPath: report.output_path, outputSha256: report.output_sha256, packagePath: report.package_path, packageSha256: report.package_sha256, reportPath: report.report_path, provenancePath: report.provenance_path, nativeKeysPath: report.native_keys_path, journalPath: report.journal_path };
  result.timelines = report.timelines ?? [];
  // the worst distance from a SONG section's own start (a section within 1 ms of 0 is written at 0, and that counts)
  const wantedOf = new Map(o.plan.songs.map((p) => [p.songId, p.cues]));
  result.maxErrorSeconds = Math.max(0, ...result.timelines.flatMap((t) => t.cues.map((c, k) => Math.abs(c.stored_seconds - (wantedOf.get(t.song_id)?.[k]?.songSeconds ?? c.seconds)))));
  result.asPlanned = receiptMatches(entries, result.timelines, toleranceOf(o.catalog));
  if (!result.asPlanned) return fail('failed', 'OUTPUT_PUBLISH_FAILED', `The project copy was written, but its receipt does not list the planned timelines. Do not use ${report.output_path}; please report this (job ${jobId}).`);
  result.state = 'complete';
  say('complete', 1, 'project copy created');
  return result;
}

