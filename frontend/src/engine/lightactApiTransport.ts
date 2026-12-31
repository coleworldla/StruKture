/**
 * LIGHTACT API — a LightAct row set to API in Settings › TRANSPORT: play, pause, stop and seek go to one timeline by its id,
 * and a cue trigger to one section by its id, through the native link (LightActApiService). transportOut.ts calls this beside what it sends the other rows over OSC, at
 * the same moments, and the rules are the same: the song that ran is stopped on its own timeline, one that was paused when
 * another plays, pause and stop go only to the timeline that received play, TC CHASE sends nothing. A row set to API sends no OSC, also while LightAct cannot be
 * reached: which way is used is the user's to change.
 *
 * LightAct goes on drawing a timeline that is on Pause, and opens a project with each one there unless its *On open* says
 * otherwise. So after every play the native link is given the other songs' and fillers' timelines, and stops those it finds on
 * Pause [0.72.2] (LightActApiService::stopPaused: behind every command, and by what LightAct says of them right then).
 *
 * Only a sure timeline is played (lightactApi.ts matchSongs: picked, bound, or the one of the song's name). No command is
 * sent twice and nothing is sent by a reconnect: a stop that never went out goes out at the user's next press; the native link holds everything back on a STANDBY computer, and this page
 * does not ask it there.
 *
 * A row with STRUKTURE SYNC LOCK on [0.72.0] gets its play when the song is heard, not at the press: a sound card that was
 * idle takes up to a second to wake, and LightAct ran that far ahead for the whole song. Until then nothing has gone out, so
 * a pause, a jump or another song meanwhile has nothing to take back. lightactSync.ts keeps it in step after that.
 */
import { invoke } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { locksSync, sendsOverApi, type CueTrigger, type TransportApp } from '@/settings/transportPresets';
import { useApp } from '@/store/app';
import { log, logRepeat } from '@/log/log';
import { fmt } from '@/time/smpte';
import { isStandbyNow, outputsHeld } from './backupGate';
import { heardFollowAt, rate as clockRate, RUN_NUDGE_SEC, useTransport, whenAudioHeard } from './clock';
import { apiDownWords, type SongMatch } from './lightactApi';
import { cueMatch, fillerMatches, matchOf, onApiFault, rowIsHere, songMatches, useLightactApi } from './lightactApiStore';

interface Step { do: 'play' | 'pause' | 'stop' | 'seek' | /** a section's id: LightAct goes to its start and plays */ 'trigger'; id: number; time?: number; /** the position runs on at this speed until it is sent (0: it stands) */ rate?: number }
/** The timeline of a row that received play, for which song or filler, and where it was put when (`at`: performance.now ms). */
interface Playing {
  forId: string;
  /** 0 = that play could not go out, so no pause or stop follows it */
  id: number; name: string; project: string; pos: number; at: number;
  /** a cue put it this far (s) ahead of the song's position, until the next play or jump */
  ahead?: number;
  /** the section that cue fired, and what was before it (undefined: nothing was known of a play): that again when LightAct did not do it */
  cue?: { id: number; before: Playing | undefined };
}
const playing = new Map<string, Playing>();
const UNPLAYED = { id: 0, name: '', project: '', pos: 0, at: 0 };
/**
 * A row's timelines that were told to pause or stop, by id. `owed`: that did not go out, so it may still run — it gets its stop
 * at the next press. `paused`: it stands, and LightAct goes on drawing it, over another timeline — it gets its stop when one plays.
 */
interface Halted extends Playing { owed: boolean; paused: boolean }
const halted = new Map<string, Map<number, Halted>>();

/** LightAct does a play this long after it was sent (measured: 28 to 61 ms), and a seek of a timeline that plays already sooner ... */
export const LAND_MS = 40;
export const SEEK_LAND_MS = 12;
/** ... and has done it by then; what it said before that is from before the jump */
export const SETTLE_MS = 120;
/** Cues that are due after a play; `ended`: those in the song's own timeline are out of date (a jump, another play) */
interface Due { cues: CueTrigger[]; ended: boolean }
/** A locked row's play that waits for the sound: its entry in `playing` (id 0: nothing went out), and the cues that are due after it. */
interface Starting { now: Playing; then: Due[] }
const starting = new Map<string, Starting>();
/** The cues of such a play that was paused before it was heard: the next play of the song brings them, for the playhead does not cross them again. */
const unfired = new Map<string, { forId: string; then: Due[] }>();
let onWaitEnd = () => {};
/** lightactSync.ts wants to know when such a wait is over: a play that could not go out brings no reading. */
export const onStartWaitEnd = (fn: () => void): void => { onWaitEnd = fn; };
const outdated = (then: Due[]): Due[] => then.map((d) => ({ ...d, ended: true }));
const waits = (app: TransportApp): Starting | undefined => { const s = starting.get(app.id); return s && playing.get(app.id) === s.now ? s : undefined; };

let moved = -Infinity;
/** When the transport last played, stopped or jumped, or a cue fired (performance.now ms): where LightAct stood before that says nothing. Told for every way a row is driven. */
export const movedAt = (): number => moved;

const nameOf = (songId: string) => useApp.getState().songs.find((s) => s.id === songId)?.name || 'the song';
const quiet = () => isStandbyNow() || outputsHeld('osc');

const driven = (): TransportApp[] => (useSettings.getState().set.transportApps || []).filter((a) => a.on && sendsOverApi(a) && !a.chase);
/** The rows driven over the API now. One that is off, on OSC or chasing timecode is not StruKture's to stop any more. */
function rows(): TransportApp[] {
  const apps = driven();
  for (const m of [playing, halted, starting, unfired]) for (const id of m.keys()) if (!apps.some((a) => a.id === id)) m.delete(id);
  return apps;
}

/** why nothing can go to this row's LightAct now ('' = it can) */
export function apiBlocked(app: TransportApp): string {
  const link = useLightactApi.getState();
  if (!rowIsHere(app)) return 'its host is another computer, and LightAct\'s API answers only on its own — switch the row to OSC';
  if (link.state === 'down') return `not connected — ${apiDownWords(link.reason, link.detail)}`;
  if (link.state !== 'connected') return 'not connected yet';
  if (!link.project) return 'no project is open in LightAct';
  if (!link.timelines.length) return 'the project LightAct has open has no timelines yet';
  return link.project.path ? '' : 'save the project in LightAct first: a timeline is known by its project file';
}

const warn = (app: TransportApp, key: string, words: string) => { if (!quiet()) logRepeat('warn', 'transport', `la-api:${app.id}:${key}`, `${app.name} · ${words}`); };

function send(app: TransportApp, project: string, steps: Step[], said = '', untaken = () => {}): void {
  if (quiet()) return;
  if (said) log('info', 'transport', `→ ${app.name} · ${said} (API)`);
  const step = steps[steps.length - 1].do, last = step === 'trigger' ? 'cue' : step;
  void invoke<{ ok?: boolean; held?: string; error?: string }>('lightactApiCommand', [project, steps]).then((r) => {
    if (r?.ok || r?.held) return;
    untaken();
    warn(app, 'untaken', `${last} not sent: ${r?.error === 'busy' ? 'LightAct is not answering, and too much waits already' : 'the connection is gone'}`);
  }, () => warn(app, 'untaken', `${last} not sent: StruKture's own link did not answer`));
}

/** The timeline is in the project LightAct has open: the same file, or that one saved under another name (the same id and name). */
function isThere(t: Playing): boolean {
  const { project, timelines } = useLightactApi.getState();
  return !!project && (t.project === project.path || timelines.some((x) => x.id === t.id && x.name === t.name));
}

function noteHalt(app: TransportApp, t: Playing, owed: boolean, paused = false): Halted {
  const note = { ...t, owed, paused };
  if (!halted.has(app.id)) halted.set(app.id, new Map());
  halted.get(app.id)!.set(t.id, note);
  return note;
}

/** LightAct's stop leaves the playhead where it is */
const stopSteps = (id: number): Step[] => [{ do: 'stop', id }, { do: 'seek', id, time: 0, rate: 0 }];

/** The stops that did not get through before, at a press that does: two timelines never run at once. `playsNow` needs none; at a `play` the paused ones stop too. */
function sendOwed(app: TransportApp, project: string, playsNow = 0, play = false): void {
  for (const note of halted.get(app.id)?.values() ?? []) {
    if (!note.owed && !(play && note.paused)) continue;
    note.owed = note.paused = false;
    if (note.id !== playsNow && isThere(note)) send(app, project, stopSteps(note.id), `stop "${nameOf(note.forId)}"`, () => { note.owed = true; });
  }
}

/** A cue that came to nothing: what played before it plays still. */
function uncue(app: TransportApp, now: Playing): void {
  if (!now.cue || playing.get(app.id) !== now) return;
  if (now.cue.before) playing.set(app.id, now.cue.before); else playing.delete(app.id);
}

/** The native link could not send a command it had taken (lightactApiStore.ts tells the LOG). */
export function apiFault(f: { do: string; id: number; why: string }): void {
  for (const app of rows()) {
    const now = playing.get(app.id), note = halted.get(app.id)?.get(f.id);
    // (one LightAct did not answer may have been done)
    if (f.do === 'trigger') { if (now?.cue?.id === f.id && f.why !== 'unanswered') uncue(app, now); }
    else if (f.do === 'play') { const it = now?.cue ? now.cue.before : now; if (it?.id === f.id && f.why !== 'unanswered') it.id = 0; }
    else if (note && f.why === 'unsent') note.owed = true;
  }
}

function unsure(m: SongMatch | undefined, project: string): string {
  const pick = 'pick one under the row › ▾ SONGS (Settings › TRANSPORT)';
  if (m?.how === 'several') return `${m.candidates.length} timelines of this name in ${project} — ${pick}`;
  if (m?.how === 'confirm') return `only part of the name fits (${m.candidates.slice(0, 3).map((t) => t.name).join(', ')}) — ${pick}`;
  return `no timeline of this name in ${project} — ${pick}`;
}

/** After the play of `songId`: every sure timeline of the other songs and fillers, of whichever row. LightAct draws those that stand on Pause too. */
function stopOthers(project: string, songId: string): void {
  if (quiet()) return;
  // what plays, and what a row that still waits for the sound plays then
  const apps = rows(), own = new Set([...[...playing.values()].map((p) => p.id), ...apps.map((app) => matchOf(app, songId)?.timeline?.id)]);
  const ids = new Set(apps.flatMap((app) => [...songMatches(app), ...fillerMatches(app)]).flatMap((m) => (m.timeline && !own.has(m.timeline.id) ? [m.timeline.id] : [])));
  // (it goes by the timelines as they are then: nothing to undo or to send again when it is not taken)
  if (ids.size) void invoke('lightactApiStopPaused', [project, [...ids]]).catch(() => {});
}

/** The song's (or filler's) timeline starts at `sec`; `rate` is the speed StruKture's position runs at. */
export function apiPlay(songId: string | null, sec: number, rate: number): void {
  moved = performance.now();
  for (const app of rows()) {
    const had = playing.get(app.id);
    if (had?.id) noteHalt(app, had, true);                       // it never got a stop: it gets it now, or when one can go out
    playing.delete(app.id);
    if (songId) playing.set(app.id, { ...UNPLAYED, forId: songId, pos: sec });
    // (a filler has no song that is heard, and neither has a TEST)
    const due = unfired.get(app.id);
    unfired.delete(app.id);
    if (songId && locksSync(app) && useTransport.getState().playing && !isFiller(songId)) playWithSound(app.id, playing.get(app.id)!, due?.forId === songId ? outdated(due.then) : []);
    else playNow(app, songId, sec, rate);
  }
}
const isFiller = (id: string) => useApp.getState().songs.some((s) => s.id === id && s.filler);

function playNow(app: TransportApp, songId: string | null, sec: number, rate: number): void {
  const why = apiBlocked(app);
  if (why) { warn(app, 'blocked', `play not sent: ${why}`); return; }
  const project = useLightactApi.getState().project!;
  const m = songId ? matchOf(app, songId) : undefined, t = m?.timeline;
  sendOwed(app, project.path, t?.id, true);
  if (!songId) return;
  if (!t) {
    // (a filler needs none: not every one has a picture of its own)
    if (!isFiller(songId) || (m && m.how !== 'none')) warn(app, `unsure:${songId}`, `"${nameOf(songId)}" is not played there: ${unsure(m, project.name)}`);
    stopOthers(project.path, songId);
    return;
  }
  const now: Playing = { forId: songId, id: t.id, name: t.name, project: project.path, pos: sec, at: performance.now() };
  playing.set(app.id, now);
  halted.get(app.id)?.delete(t.id);
  send(app, project.path, [{ do: 'seek', id: t.id, time: sec, rate }, { do: 'play', id: t.id }], `play "${nameOf(songId)}" @ ${fmt(sec)}`, () => { now.id = 0; });
  stopOthers(project.path, songId);
}

/** Where the song will be heard when LightAct has done what is sent now. A jump that is not heard yet: that much before its place, so that the two are together once it is. */
export function heardAtLanding(landMs = LAND_MS): number {
  const h = heardFollowAt(performance.now());
  return Math.max(0, h.pos + (landMs / 1000 - h.holdSec) * clockRate());
}

/** STRUKTURE SYNC LOCK: the play of `now` goes out when the song is heard, to where it is by then. */
function playWithSound(appId: string, now: Playing, then: Due[]): void {
  const start: Starting = { now, then };
  starting.set(appId, start);
  void whenAudioHeard(undefined, LAND_MS).then(() => {
    const app = rows().find((a) => a.id === appId);
    if (starting.get(appId) !== start) return;
    const mine = app && waits(app) === start;
    starting.delete(appId);
    if (mine && useTransport.getState().playing) {
      moved = performance.now();
      playNow(app, now.forId, Math.max(now.pos, heardAtLanding()), clockRate());
      for (const d of start.then) fireCues(app, now.forId!, d.cues, d.ended);
    }
    onWaitEnd();
  });
}

/** What STRUKTURE SYNC LOCK holds on a row: the timeline that plays for the song, and how far (s) a cue put it ahead of the song. 'starting': its play waits for the sound. */
export function lockedTo(app: TransportApp): { forId: string; id: number; name: string; ahead: number } | 'starting' | null {
  if (waits(app)) return 'starting';
  const it = playing.get(app.id);
  return it?.id && isThere(it) ? { forId: it.forId, id: it.id, name: it.name, ahead: it.ahead ?? 0 } : null;
}
/** One seek of that timeline to `time`, while it plays. False: it cannot go out now. */
export function putRight(app: TransportApp, time: number, rate: number): boolean {
  const it = playing.get(app.id);
  if (quiet() || !it?.id || apiBlocked(app) || !rows().some((a) => a.id === app.id)) return false;
  it.pos = time;
  it.at = moved = performance.now();
  send(app, useLightactApi.getState().project!.path, [{ do: 'seek', id: it.id, time, rate }]);
  return true;
}

/** Pause or stop for the song (or filler) that plays: its timeline that received play, whatever the song has by now. */
export function apiHalt(cmd: 'pause' | 'stop', songId: string): void {
  moved = performance.now();
  for (const app of rows()) {
    const why = apiBlocked(app), had = playing.get(app.id), start = waits(app);
    if (had && had.forId !== songId) continue;
    if (start?.then.length) unfired.set(app.id, { forId: songId, then: start.then });
    playing.delete(app.id);
    if (why) {
      if (had?.id) { noteHalt(app, had, true); warn(app, 'blocked', `${cmd} not sent: ${why}`); }
      continue;
    }
    const project = useLightactApi.getState().project!.path;
    sendOwed(app, project);
    if (had && !had.id) continue;
    if (had && !isThere(had)) { warn(app, 'other-project', `${cmd} not sent: LightAct has another project open than the one "${nameOf(songId)}" was played in`); continue; }
    // (nothing known of a play: the row was on OSC then, and it went to the song's timeline)
    const t = matchOf(app, songId)?.timeline, it = had ?? (t && { ...UNPLAYED, forId: songId, id: t.id, name: t.name, project });
    if (!it) continue;
    const note = noteHalt(app, it, false, cmd === 'pause');
    send(app, project, cmd === 'pause' ? [{ do: 'pause', id: it.id }] : stopSteps(it.id), `${cmd} "${nameOf(songId)}"`, () => { note.owed = true; });
  }
}

/**
 * The song's cue triggers between two moments of the playhead (`from` < at ≤ `to`). One in the song's own timeline is a play of
 * it as well: that timeline gets the next pause or stop. One in another timeline starts that one, and like over OSC nothing
 * here stops it again. A cue that cannot go out is said, and not fired later. `ended`: these are what the run still had when the
 * song ended or a loop jumped back: the stop or the jump of the song's own timeline comes with that, before or after this, so a
 * cue in that timeline is left out.
 */
export function apiCues(from: number, to: number, songId: string | null, ended = false): void {
  if (!songId) return;
  const dueIn = (app: TransportApp) => (app.songCues?.[songId] ?? []).filter((c) => c.cue.trim() && c.at > from && c.at <= to).sort((a, b) => a.at - b.at);
  if ((useSettings.getState().set.transportApps || []).some((a) => a.on && dueIn(a).length)) moved = performance.now();
  for (const app of rows()) {
    const due = dueIn(app), start = waits(app);
    if (!due.length) continue;
    // (a cue at the very start of a song comes after its play)
    if (start) start.then.push({ cues: due, ended }); else fireCues(app, songId, due, ended);
  }
}
function fireCues(app: TransportApp, songId: string, due: readonly CueTrigger[], ended: boolean): void {
  const blocked = apiBlocked(app), { project } = useLightactApi.getState();
  for (const c of due) {
    const had = playing.get(app.id), ran = had?.id && had.forId === songId && isThere(had) ? had : undefined;
    const own = ran ?? matchOf(app, songId)?.timeline;
    const { section, why } = blocked ? { section: null, why: blocked } : cueMatch(app, songId, c.cue, own?.id);
    if (!section) { warn(app, `cue:${c.cue.trim()}`, `cue ${c.cue.trim()} not fired: ${why}`); continue; }
    const inOwn = own?.id === section.timelineId;
    if (inOwn && ended) continue;
    sendOwed(app, project!.path, section.timelineId);
    halted.get(app.id)?.delete(section.timelineId);
    let undo = () => {};
    if (inOwn) {
      if (had) had.cue = undefined;                              // one step back is enough
      const now: Playing = { forId: songId, id: own!.id, name: own!.name, project: project!.path, pos: section.start, at: performance.now(), ahead: section.start - c.at, cue: { id: section.id, before: had } };
      playing.set(app.id, now);
      undo = () => uncue(app, now);
    }
    send(app, project!.path, [{ do: 'trigger', id: section.id }], `cue ${c.cue.trim()}${c.name || section.name ? ` (${c.name || section.name})` : ''} @ ${fmt(c.at)}`, undo);
  }
}

/**
 * The song's timeline goes to `sec`; rate 0 = StruKture stands. `jump` false: StruKture only corrected itself a little (a
 * follower, TEMPO) — LightAct plays at its own steady speed and every seek shows in the picture, so a timeline that plays is
 * set right only once the two are RUN_NUDGE_SEC apart. With STRUKTURE SYNC LOCK on that is lightactSync.ts's, by what
 * LightAct says of itself.
 */
export function apiSeek(songId: string | null, sec: number, rate: number, jump: boolean): void {
  if (jump) moved = performance.now();
  if (!songId) return;
  for (const app of rows()) {
    const start = waits(app);
    if (jump) unfired.delete(app.id);                             // the playhead crosses them again, or never did
    if (start) {                                                  // its play goes to where the song is then
      start.now.pos = sec;
      if (jump) start.then = outdated(start.then);
      continue;
    }
    if (apiBlocked(app) || (!jump && locksSync(app))) continue;
    const had = playing.get(app.id), at = performance.now();
    const own = had?.id && had.forId === songId && isThere(had) ? had : undefined;
    // (a locked timeline that plays is held to what is heard: on a slow sound output that comes well after the jump)
    const to = jump ? (own && rate > 0 && locksSync(app) ? heardAtLanding(SEEK_LAND_MS) : sec) : sec + (own?.ahead ?? 0);
    if (!jump && (!own || Math.abs(own.pos + (at - own.at) / 1000 - to) <= RUN_NUDGE_SEC)) continue;
    const id = own?.id ?? matchOf(app, songId)?.timeline?.id;
    if (!id) continue;
    if (own) { own.pos = to; own.at = at; if (jump) own.ahead = 0; }
    moved = at;
    send(app, useLightactApi.getState().project!.path, [{ do: 'seek', id, time: to, rate }]);
  }
}

/** While TRANSPORT OUT runs: a row that went over to OSC or to timecode, or off, takes back what still waits for LightAct. Returns the stop. */
export function followApiRows(): () => void {
  // (not when this file is read: lightactApiStore.ts and it import each other, and either may be read first)
  onApiFault(apiFault);
  playing.clear();
  halted.clear();
  starting.clear();
  unfired.clear();
  let was = driven().map((a) => a.id);
  return useSettings.subscribe((s, prev) => {
    if (s.set.transportApps === prev.set.transportApps) return;
    const now = rows().map((a) => a.id), left = was.some((id) => !now.includes(id));
    was = now;
    if (left && useLightactApi.getState().state === 'connected') void invoke('lightactApiDrop').catch(() => {});
  });
}
