/**
 * LIGHTACT API — the page's half of the link to the LightAct (4.18+) on this computer: which of its timelines each set-list
 * song has, and the words for how the link stands. Pure; lightactApiStore.ts connects it to the native link
 * (LightActApiService), the settings and the LOG, and lightactApiTransport.ts drives a row set to API.
 *
 * A song takes a timeline by itself only when it is certain: the one the user picked, the one LIGHTACT BRIDGE writes the
 * song to in this project, or the only one of the song's name — or of its first 31 characters, all LightAct keeps, when no
 * other song of the set list begins with them. A timeline whose name merely contains the song's (or the
 * other way round) is offered, never taken: over the API the wrong one would play. LIGHTACT BRIDGE does take such a one by
 * itself, so its word does not count there. A cue trigger is the same: it fires the one section with its cue number, or
 * nothing. Timeline ids belong to one project, so a pick is kept per project file; the
 * copy an export wrote takes the picks of the file it came from while the timeline has the same id and the same name.
 */
import { LIGHTACT_CUE_PREFIX, type TimelinePick } from '@/settings/transportPresets';
import { projectLineage } from './lightactExport';
import { timelineNameFor } from './lightactTimelines';

export type { TimelinePick };
export interface ApiTimeline { id: number; name: string; duration: number }
export interface ApiSection { id: number; timelineId: number; name: string; start: number; end: number; cueX: number; cueY: number; cueZ: number }

/** The native link as its snapshot tells it (LightActApiService.h). */
export interface ApiLink {
  state: 'off' | 'connecting' | 'connected' | 'down';
  reason: string;
  detail: string;
  stalled: boolean;
  /** `path` as LightAct says it; `file` the same without links and mapped drives [0.70.0] */
  project: { path: string; name: string; file?: string } | null;
}

/** how a song got its timeline — `several`, `confirm` (a part of the name) and `none` have no timeline */
export type MatchHow = 'pick' | 'binding' | 'name' | 'several' | 'confirm' | 'none';
export interface SongMatch {
  songId: string;
  how: MatchHow;
  timeline: ApiTimeline | null;
  /** `several`, `confirm`: the timelines it may be */
  candidates: ApiTimeline[];
  /** `name`: LightAct cut the timeline's name, and it is the song's as far as it goes */
  cut?: true;
  /** the timeline picked for the song is no longer in the project: its name when it was picked */
  lostPick?: string;
}
export interface MatchSong {
  id: string;
  name: string;
  pick?: TimelinePick;
  /** picked in the project file this one was exported from */
  inherited?: TimelinePick;
  boundId?: number | null;
}

/** shorter keys are a part of nearly every name */
const MIN_PART = 3;

/** A name as a key: lightactTimelines' nameKey (the `_TC_hhmmssff` tail dropped, letters and digits, lower case), with the letters of every script and without accents. */
export function apiNameKey(name: string): string {
  return timelineNameFor(name).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, '');
}

/** LightAct keeps this many characters of a timeline's name (measured on 4.18.0, names in plain letters). */
const NAME_KEPT = 31;
/** What LightAct keeps of a longer name, as keys: cut with its timecode tail or without. [] = it is kept whole. */
function cutKeys(name: string): string[] {
  return [timelineNameFor(name), name].filter((n) => n.length > NAME_KEPT).map((n) => apiNameKey(n.slice(0, NAME_KEPT)));
}

/** `set`: every song and filler of the set list, when `songs` is only a part of it. Two that LightAct cuts to one name are both left to the user. */
export function matchSongs(songs: readonly MatchSong[], timelines: readonly ApiTimeline[], set: readonly Pick<MatchSong, 'name'>[] = songs): SongMatch[] {
  const keyed = timelines.map((timeline) => ({ timeline, key: apiNameKey(timeline.name) })).filter((t) => t.key);
  const byId = new Map(timelines.map((t) => [t.id, t]));
  return songs.map((song): SongMatch => {
    const own = song.pick && byId.get(song.pick.id), from = song.inherited && byId.get(song.inherited.id);
    const picked = own ?? (from?.name === song.inherited?.name ? from : undefined);
    if (picked) return { songId: song.id, how: 'pick', timeline: picked, candidates: [] };
    const lost = song.pick ? { lostPick: song.pick.name } : {};
    const want = apiNameKey(song.name);
    const bound = song.boundId ? byId.get(song.boundId) : undefined, boundKey = bound ? apiNameKey(bound.name) : '';
    // a name the bridge cannot have matched by itself, or all of the song's own
    if (bound && (boundKey === want || !(boundKey.includes(want) || want.includes(boundKey)))) return { songId: song.id, how: 'binding', timeline: bound, candidates: [], ...lost };
    const exact = want ? keyed.filter((t) => t.key === want).map((t) => t.timeline) : [];
    if (exact.length === 1) return { songId: song.id, how: 'name', timeline: exact[0], candidates: [], ...lost };
    if (exact.length) return { songId: song.id, how: 'several', timeline: null, candidates: exact, ...lost };
    const kept = cutKeys(song.name), cut = kept.length ? keyed.filter((t) => t.timeline.name.length === NAME_KEPT && kept.includes(t.key)) : [];
    const shared = cut.some(({ key }) => set.some((o) => { const other = apiNameKey(o.name); return other !== want && (other === key || cutKeys(o.name).includes(key)); }));
    if (cut.length && !shared) {
      if (cut.length === 1) return { songId: song.id, how: 'name', timeline: cut[0].timeline, candidates: [], cut: true, ...lost };
      return { songId: song.id, how: 'several', timeline: null, candidates: cut.map((t) => t.timeline), ...lost };
    }
    const part = keyed.filter(({ key }) => Math.min(key.length, want.length) >= MIN_PART && (key.includes(want) || want.includes(key))).map((t) => t.timeline);
    return { songId: song.id, how: part.length ? 'confirm' : 'none', timeline: null, candidates: part, ...lost };
  });
}

/** A section's cue number as LightAct writes it in the cue's OSC address, "1.2.3"; '' = it has none. */
export const cueNumber = (s: Pick<ApiSection, 'cueX' | 'cueY' | 'cueZ'>): string => (Math.min(s.cueX, s.cueY, s.cueZ) < 0 ? '' : `${s.cueX}.${s.cueY}.${s.cueZ}`);

export interface CueMatch { section: ApiSection | null; /** why there is none, in words; '' for a trigger with no cue typed yet */ why: string }
/**
 * The section a cue trigger fires: the one with its cue number in the song's own timeline, else the only one of the project
 * (a cue may live in a timeline of its own). LightAct lists no markers over the API: a marker's cue number fires over OSC only.
 */
export function matchCue(cue: string, sections: readonly ApiSection[], timelineId: number | undefined, project: string): CueMatch {
  const typed = cue.trim(), want = typed.startsWith(LIGHTACT_CUE_PREFIX) ? typed.slice(LIGHTACT_CUE_PREFIX.length).trim() : typed;
  if (!want) return { section: null, why: '' };
  if (want.startsWith('/')) return { section: null, why: 'over the API a cue goes by its section\'s cue number (1.2.3), not by an address of your own' };
  const all = sections.filter((s) => cueNumber(s) === want), own = all.filter((s) => s.timelineId === timelineId);
  if (own.length === 1 || (!own.length && all.length === 1)) return { section: own[0] ?? all[0], why: '' };
  const names = (l: readonly ApiSection[]) => l.slice(0, 3).map((s) => s.name).join(', ');
  if (own.length) return { section: null, why: `${own.length} sections of the song's timeline have this cue number (${names(own)})` };
  if (all.length) return { section: null, why: `${all.length} sections have this cue number in ${project} (${names(all)}), and none is in the song's own timeline` };
  return { section: null, why: `no section has this cue number in ${project}` };
}

/** A project file as a key: one file however its path is written. */
export const projectKey = (path: string): string => path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

type Picks = Record<string, Record<string, TimelinePick>>;
/** Two project files of one export lineage: `Show.la` and the `Show__curves_<job>.la` beside it. */
function sameLineage(a: string, b: string): boolean {
  const x = projectLineage(a), y = projectLineage(b);
  return x.folder === y.folder && x.stem === y.stem;
}

/** The row's picks with this one set. `null` forgets it, in every file of the export lineage: the one it came from would bring it back. */
export function withPick(picks: Picks | undefined, songId: string, projectPath: string, pick: TimelinePick | null): Picks {
  const own = { ...picks?.[songId] }, out = { ...picks };
  if (pick) own[projectKey(projectPath)] = { id: pick.id, name: pick.name };
  else for (const path of Object.keys(own)) if (sameLineage(path, projectPath)) delete own[path];
  if (Object.keys(own).length) out[songId] = own; else delete out[songId];
  return out;
}

/** A song's pick for a project file: its own, or the one made in another file of the same export lineage (`Show.la` → `Show__curves_<job>.la`), the newest first. */
export function pickFor(picks: Record<string, TimelinePick> | undefined, projectPath: string): { pick?: TimelinePick; inherited?: TimelinePick } {
  if (!picks || !projectPath) return {};
  const own = picks[projectKey(projectPath)];
  if (own) return { pick: own };
  const from = Object.keys(picks).reverse().find((path) => sameLineage(path, projectPath));
  return from ? { inherited: picks[from] } : {};
}

/** The API answers on 127.0.0.1 only: a row reaches it when its host is this computer (`own`: its network addresses). */
export function isThisComputer(host: string, own: readonly string[]): boolean {
  const h = host.trim().toLowerCase();
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h) || (h !== '' && own.includes(h));
}

/** Why the link is down, in words. */
export function apiDownWords(reason: string, detail: string): string {
  switch (reason) {
    case 'closed': return 'LightAct is not open on this computer, or its API is off: LightAct › Edit › Preferences › Enable REST & WebUI, then restart LightAct (4.18 or newer)';
    case 'not-api': return 'port 9899 answers, but not with LightAct\'s API: it needs LightAct 4.18 or newer';
    case 'no-answer': return 'LightAct stopped answering — trying again';
    case 'lost': return 'LightAct closed the connection — trying again';
    case 'bad-answer': return `LightAct's answer could not be read${detail ? ` (${detail})` : ''} — trying again`;
    case 'missing': return `this LightAct's API lacks ${detail || 'something StruKture needs'}: update LightAct`;
    case 'refused': return `LightAct refused the connection${detail ? `: ${detail}` : ''}`;
    default: return 'no connection to LightAct — trying again';
  }
}

export interface ApiStatus { tone: 'ok' | 'wait' | 'bad' | 'off'; text: string }

/** The LightAct row's line. `here`: the row's host is this computer; `drives`: the row is set to API, not OSC. */
export function apiStatus(link: ApiLink & { timelines: readonly ApiTimeline[] }, here: boolean, matches: readonly SongMatch[], drives = false): ApiStatus {
  if (!here && drives) return { tone: 'bad', text: 'nothing is sent · LightAct\'s API answers only on its own computer, and this row\'s host is another one: set the host to 127.0.0.1, or switch this row to OSC' };
  if (!here) return { tone: 'off', text: 'not used · LightAct\'s API answers only on its own computer, and this row\'s host is another one. OSC works as always' };
  if (link.state === 'down') return { tone: 'bad', text: `not connected · ${drives ? 'nothing goes to LightAct until it is, or you switch this row to OSC · ' : ''}${apiDownWords(link.reason, link.detail)}` };
  if (link.state !== 'connected') return { tone: 'wait', text: 'connecting…' };
  const project = link.project ? link.project.name || 'a project not saved yet' : '';
  if (link.stalled) return { tone: 'wait', text: `connected${project ? ` · ${project}` : ''} · LightAct is not answering right now (it does not while it loads a project)` };
  if (!link.project) return { tone: 'wait', text: 'connected · no project open in LightAct' };
  if (drives && !link.project.path) return { tone: 'bad', text: `connected · ${project} · save it in LightAct: nothing is sent until then, a timeline is known by its project file` };
  // LightAct names a project before it has read it: for a moment there is no timeline in it
  if (!link.timelines.length) return { tone: 'wait', text: `connected · ${project} · no timelines in it yet` };
  const n = (...hows: MatchHow[]) => matches.filter((m) => hows.includes(m.how)).length;
  const have = n('pick', 'binding', 'name'), all = matches.length;
  const parts = [`connected · ${project}`, all ? `${have} of ${all} ${all === 1 ? 'song has' : 'songs have'} a timeline` : 'no songs in the set list'];
  if (n('confirm')) parts.push(`${n('confirm')} to confirm`);
  if (n('several')) parts.push(`${n('several')} with several`);
  if (n('none')) parts.push(`${n('none')} with none`);
  // a pick is kept per project file: without one there is no ▾ SONGS
  if (!link.project.path && have < all) parts.push('save the LightAct project to choose timelines');
  return { tone: 'ok', text: parts.join(' · ') };
}
