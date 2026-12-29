/**
 * LIGHTACT API — a LightAct row set to API in Settings › TRANSPORT: play, pause, stop and seek go to one timeline by its id,
 * through the native link (LightActApiService). transportOut.ts calls this beside what it sends the other rows over OSC, at
 * the same moments, and the rules are the same: the song that ran is stopped on its own timeline, pause and stop go only to
 * the timeline that received play, TC CHASE sends nothing. A row set to API sends no OSC, also while LightAct cannot be
 * reached: which way is used is the user's to change.
 *
 * Only a sure timeline is played (lightactApi.ts matchSongs: picked, bound, or the one of the song's name). No command is
 * sent twice and nothing is sent by a reconnect: a stop that never went out goes out at the user's next press; the native link holds everything back on a STANDBY computer, and this page
 * does not ask it there.
 */
import { invoke } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { sendsOverApi, type TransportApp } from '@/settings/transportPresets';
import { useApp } from '@/store/app';
import { log, logRepeat } from '@/log/log';
import { fmt } from '@/time/smpte';
import { isStandbyNow, outputsHeld } from './backupGate';
import { RUN_NUDGE_SEC } from './clock';
import { apiDownWords, type SongMatch } from './lightactApi';
import { matchOf, onApiFault, rowIsHere, useLightactApi } from './lightactApiStore';

interface Step { do: 'play' | 'pause' | 'stop' | 'seek'; id: number; time?: number; /** the position runs on at this speed until it is sent (0: it stands) */ rate?: number }
/** The timeline of a row that received play, for which song or filler, and where it was put when (`at`: performance.now ms). */
interface Playing { forId: string; /** 0 = that play could not go out, so no pause or stop follows it */ id: number; name: string; project: string; pos: number; at: number }
const playing = new Map<string, Playing>();
const UNPLAYED = { id: 0, name: '', project: '', pos: 0, at: 0 };
/** a row's timelines that were told to pause or stop, by id; `owed`: that did not go out, so it may still run — it gets its stop at the next press */
const halted = new Map<string, Map<number, Playing & { owed?: boolean }>>();

const nameOf = (songId: string) => useApp.getState().songs.find((s) => s.id === songId)?.name || 'the song';
const quiet = () => isStandbyNow() || outputsHeld('osc');

const driven = (): TransportApp[] => (useSettings.getState().set.transportApps || []).filter((a) => a.on && sendsOverApi(a) && !a.chase);
/** The rows driven over the API now. One that is off, on OSC or chasing timecode is not StruKture's to stop any more. */
function rows(): TransportApp[] {
  const apps = driven();
  for (const m of [playing, halted]) for (const id of m.keys()) if (!apps.some((a) => a.id === id)) m.delete(id);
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
  void invoke<{ ok?: boolean; held?: string; error?: string }>('lightactApiCommand', [project, steps]).then((r) => {
    if (r?.ok || r?.held) return;
    untaken();
    warn(app, 'untaken', `${steps[steps.length - 1].do} not sent: ${r?.error === 'busy' ? 'LightAct is not answering, and too much waits already' : 'the connection is gone'}`);
  }, () => warn(app, 'untaken', `${steps[steps.length - 1].do} not sent: StruKture's own link did not answer`));
}

/** The timeline is in the project LightAct has open: the same file, or that one saved under another name (the same id and name). */
function isThere(t: Playing): boolean {
  const { project, timelines } = useLightactApi.getState();
  return !!project && (t.project === project.path || timelines.some((x) => x.id === t.id && x.name === t.name));
}

function noteHalt(app: TransportApp, t: Playing, owed: boolean): Playing & { owed?: boolean } {
  const note = { ...t, owed };
  if (!halted.has(app.id)) halted.set(app.id, new Map());
  halted.get(app.id)!.set(t.id, note);
  return note;
}

/** LightAct's stop leaves the playhead where it is */
const stopSteps = (id: number): Step[] => [{ do: 'stop', id }, { do: 'seek', id, time: 0, rate: 0 }];

/** The stops that did not get through before, at a press that does: two timelines never run at once. `playsNow` needs none. */
function sendOwed(app: TransportApp, project: string, playsNow = 0): void {
  for (const note of halted.get(app.id)?.values() ?? []) {
    if (!note.owed) continue;
    note.owed = false;
    if (note.id !== playsNow && isThere(note)) send(app, project, stopSteps(note.id), `stop "${nameOf(note.forId)}"`, () => { note.owed = true; });
  }
}

/** The native link could not send a command it had taken (lightactApiStore.ts tells the LOG). */
export function apiFault(f: { do: string; id: number; why: string }): void {
  for (const app of rows()) {
    const now = playing.get(app.id), note = halted.get(app.id)?.get(f.id);
    // (one LightAct did not answer may have been done)
    if (f.do === 'play') { if (now?.id === f.id && f.why !== 'unanswered') now.id = 0; }
    else if (note && f.why === 'unsent') note.owed = true;
  }
}
onApiFault(apiFault);

function unsure(m: SongMatch | undefined, project: string): string {
  const pick = 'pick one under the row › ▾ SONGS (Settings › TRANSPORT)';
  if (m?.how === 'several') return `${m.candidates.length} timelines of this name in ${project} — ${pick}`;
  if (m?.how === 'confirm') return `only part of the name fits (${m.candidates.slice(0, 3).map((t) => t.name).join(', ')}) — ${pick}`;
  return `no timeline of this name in ${project} — ${pick}`;
}

/** The song's (or filler's) timeline starts at `sec`; `rate` is the speed StruKture's position runs at. */
export function apiPlay(songId: string | null, sec: number, rate: number): void {
  for (const app of rows()) {
    const why = apiBlocked(app), had = playing.get(app.id);
    if (had?.id) noteHalt(app, had, true);                       // it never got a stop: it gets it now, or when one can go out
    playing.delete(app.id);
    if (songId) playing.set(app.id, { ...UNPLAYED, forId: songId });
    if (why) { warn(app, 'blocked', `play not sent: ${why}`); continue; }
    const project = useLightactApi.getState().project!;
    const m = songId ? matchOf(app, songId) : undefined, t = m?.timeline;
    sendOwed(app, project.path, t?.id);
    if (!songId) continue;
    if (!t) {
      // (a filler needs none: not every one has a picture of its own)
      const filler = useApp.getState().songs.some((s) => s.id === songId && s.filler);
      if (!filler || (m && m.how !== 'none')) warn(app, `unsure:${songId}`, `"${nameOf(songId)}" is not played there: ${unsure(m, project.name)}`);
      continue;
    }
    const now: Playing = { forId: songId, id: t.id, name: t.name, project: project.path, pos: sec, at: performance.now() };
    playing.set(app.id, now);
    halted.get(app.id)?.delete(t.id);
    send(app, project.path, [{ do: 'seek', id: t.id, time: sec, rate }, { do: 'play', id: t.id }], `play "${nameOf(songId)}" @ ${fmt(sec)}`, () => { now.id = 0; });
  }
}

/** Pause or stop for the song (or filler) that plays: its timeline that received play, whatever the song has by now. */
export function apiHalt(cmd: 'pause' | 'stop', songId: string): void {
  for (const app of rows()) {
    const why = apiBlocked(app), had = playing.get(app.id);
    if (had && had.forId !== songId) continue;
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
    const note = noteHalt(app, it, false);
    send(app, project, cmd === 'pause' ? [{ do: 'pause', id: it.id }] : stopSteps(it.id), `${cmd} "${nameOf(songId)}"`, () => { note.owed = true; });
  }
}

/**
 * The song's timeline goes to `sec`; rate 0 = StruKture stands. `jump` false: StruKture only corrected itself a little (a
 * follower, TEMPO) — LightAct plays at its own steady speed and every seek shows in the picture, so a timeline that plays is
 * set right only once the two are RUN_NUDGE_SEC apart.
 */
export function apiSeek(songId: string | null, sec: number, rate: number, jump: boolean): void {
  if (!songId) return;
  for (const app of rows()) {
    if (apiBlocked(app)) continue;
    const had = playing.get(app.id), at = performance.now();
    const own = had?.id && had.forId === songId && isThere(had) ? had : undefined;
    if (!jump && (!own || Math.abs(own.pos + (at - own.at) / 1000 - sec) <= RUN_NUDGE_SEC)) continue;
    const id = own?.id ?? matchOf(app, songId)?.timeline?.id;
    if (!id) continue;
    if (own) { own.pos = sec; own.at = at; }
    send(app, useLightactApi.getState().project!.path, [{ do: 'seek', id, time: sec, rate }]);
  }
}

/** While TRANSPORT OUT runs: a row that went over to OSC or to timecode, or off, takes back what still waits for LightAct. Returns the stop. */
export function followApiRows(): () => void {
  playing.clear();
  halted.clear();
  let was = driven().map((a) => a.id);
  return useSettings.subscribe((s, prev) => {
    if (s.set.transportApps === prev.set.transportApps) return;
    const now = rows().map((a) => a.id), left = was.some((id) => !now.includes(id));
    was = now;
    if (left && useLightactApi.getState().state === 'connected') void invoke('lightactApiDrop').catch(() => {});
  });
}
