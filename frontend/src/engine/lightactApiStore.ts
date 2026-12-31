/**
 * LIGHTACT API — the link while the app runs. It is wanted while a Settings › TRANSPORT row with the LightAct preset is on
 * and its host is this computer, and while the LIGHTACT BRIDGE panel is open (SEND TO OPEN LIGHTACT, lightactSend.ts): then the native link (LightActApiService) connects to LightAct's API and the page asks it
 * once a second what it read, and which commands went wrong. Nothing here plays or moves anything in LightAct: a row set to
 * API is driven by lightactApiTransport.ts, and one set to OSC sends what it always did.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import type { TransportApp } from '@/settings/transportPresets';
import { useApp, type Song } from '@/store/app';
import { log, logRepeat } from '@/log/log';
import { allSongData } from './state';
import { apiDownWords, isThisComputer, matchCue, matchSongs, pickFor, projectKey, withPick, type ApiLink, type ApiSection, type ApiTimeline, type CueMatch, type SongMatch, type TimelinePick } from './lightactApi';

const POLL_MS = 1000;
/** ... and this often while somebody looks at LightAct's own time (watchLightactTime) */
const WATCH_MS = 250;
/** this computer's addresses are read again this often while a LightAct row names a network address */
const ADDRESSES_MS = 30_000;

interface LightactApiState extends ApiLink {
  /** goes up when the project, a timeline or a section changed */
  revision: number;
  timelines: ApiTimeline[];
  sections: ApiSection[];
  /** this computer's network addresses */
  own: string[];
}
/** a command that went wrong, as the native link numbers them (LightActApiService.h) */
export interface Fault { n: number; do: string; id: number; why: string; detail: string }
type Snapshot = ApiLink & { revision: number; timelines?: ApiTimeline[]; sections?: ApiSection[]; faults?: Fault[]; /** what stood on Pause beside the song that plays, and was stopped just now */ stopped?: { n: number; id: number }[]; clock?: { age: number; timelines: { id: number; state: string; time: number }[] } };

const OFF = { state: 'off' as const, reason: '', detail: '', stalled: false, project: null, revision: -1, timelines: [], sections: [] };
export const useLightactApi = create<LightactApiState>(() => ({ ...OFF, own: [] }));

/** Where LightAct's timelines stood (`time` in seconds) at `at`, performance.now ms: what LightAct said last. lightactApiClock.ts reads it. */
export interface Reading { at: number; by: Map<number, { state: string; time: number }>; /** how long the page took to get it (ms): `at` is no surer than that */ slack?: number }
/** null: nobody looks (watchLightactTime), or the link has none */
export const useLightactReading = create<{ reading: Reading | null }>(() => ({ reading: null }));

let unsub: (() => void) | null = null;
/** the LIGHTACT BRIDGE panel and its SEND keep the link while they need it, with no row on too */
let holds = 0;
let timer: ReturnType<typeof setInterval> | null = null;
let wanted = false;
/** an answer from before the link was last switched on or off is not taken */
let turn = 0;
let asking = false;
let addressesAt = -Infinity;
let said = '';
/** the last fault that was told; null = none read since the link was switched on (what went wrong before is no news) */
let lastFault: number | null = null;
/** the same for the timelines the link stopped because they stood on Pause */
let lastStopped: number | null = null;
/** the timelines' and the sections' names, kept while the link is down */
const names = new Map<number, string>(), sectionNames = new Map<number, string>();
let hearFault: (f: Pick<Fault, 'do' | 'id' | 'why'>) => void = () => {};
/** lightactApiTransport.ts remembers which timeline plays, and hears here of a command that went wrong. */
export function onApiFault(fn: typeof hearFault): void { hearFault = fn; }

const rows = () => (useSettings.getState().set.transportApps || []).filter((a) => a.on && a.preset === 'lightact');
export const rowIsHere = (app: Pick<TransportApp, 'host'>): boolean => isThisComputer(app.host, useLightactApi.getState().own);

/** the LOG: connected (with the project), or why not — once per change */
function tell(s: LightactApiState): void {
  const now = s.state === 'connected' ? `connected · ${s.project ? s.project.name || 'a project not saved yet' : 'no project open in LightAct'}` : s.state === 'down' ? `not connected · ${apiDownWords(s.reason, s.detail)}` : '';
  if (!now || now === said) return;
  const lost = said.startsWith('connected') && s.state === 'down';
  // only the open panel wants it: that LightAct is not there is no news
  if (s.state === 'down' && !lost && !rows().some(rowIsHere)) return;
  said = now;
  log(lost ? 'warn' : 'info', 'lightact', `LIGHTACT API · ${now}`);
}

/** The commands that went wrong since the last look. None is sent again. */
function tellFaults(faults: readonly Fault[]): void {
  const news = lastFault === null ? [] : faults.filter((f) => f.n > lastFault!);
  lastFault = Math.max(lastFault ?? 0, ...faults.map((f) => f.n));
  for (const f of news) {
    const cue = f.do === 'trigger', name = (cue ? sectionNames : names).get(f.id);
    const what = cue ? `cue ${name ? `"${name}"` : `of section ${f.id}`}` : `${f.do} ${name ? `"${name}"` : `timeline ${f.id}`}`;
    const words = f.why === 'refused' ? `LightAct refused ${what}${f.detail ? `: ${f.detail}` : ''}`
      : f.why === 'unanswered' ? `LightAct gave no answer to ${what}: it may not have done it, and it is not sent again`
      : f.why === 'unsent' ? `${what} was not sent: ${apiDownWords(f.detail, '')}`
      : f.why === 'project' ? `${what} was not sent: LightAct has another project open`
      : f.why === 'late' ? `${what} was not fired: LightAct did not answer when it was due, and by now it would jump back in the song`
      : f.why === 'dropped' ? `${what} was not sent: the row is no longer driven over the API`
      : '';                                       // 'standby': the BACKUP says so itself
    if (words) logRepeat('warn', 'transport', `la-api-fault:${f.why}:${f.do}:${f.id}`, `LIGHTACT API · ${words}`);
    hearFault(f);
  }
}

/** The other songs' timelines that stood on Pause and were stopped since the last look (lightactApiTransport.ts stopOthers). */
function tellStopped(stopped: readonly { n: number; id: number }[]): void {
  const news = lastStopped === null ? [] : stopped.filter((s) => s.n > lastStopped!);
  lastStopped = Math.max(lastStopped ?? 0, ...stopped.map((s) => s.n));
  if (!news.length) return;
  const list = news.slice(0, 3).map((s) => `"${names.get(s.id) ?? `timeline ${s.id}`}"`).join(', '), more = news.length - 3;
  log('info', 'transport', `LIGHTACT API · stopped ${list}${more > 0 ? ` and ${more} more` : ''}: ${news.length === 1 ? 'it was' : 'they were'} on Pause, and LightAct goes on drawing a paused timeline`);
}

function take(r: Snapshot | null | undefined, slack = 0): void {
  if (!r || typeof r !== 'object' || !r.state) return;
  const clock = r.state === 'connected' ? r.clock : undefined;
  if (clock || useLightactReading.getState().reading)
    useLightactReading.setState({ reading: clock ? { at: performance.now() - clock.age, slack, by: new Map(clock.timelines.map((t) => [t.id, { state: t.state, time: t.time }])) } : null });
  tellFaults(r.faults ?? []);                     // before the names: one meant for the project before is told by its name there
  for (const t of r.timelines ?? []) names.set(t.id, t.name);
  for (const s of r.sections ?? []) sectionNames.set(s.id, s.name);
  tellStopped(r.stopped ?? []);
  const had = useLightactApi.getState();
  const reason = r.reason ?? '', detail = r.detail ?? '', stalled = !!r.stalled, project = r.project ?? null, revision = r.revision ?? -1;
  // asked every second: what is the same draws nothing (the project and the lists only change with the revision)
  if (r.state === had.state && reason === had.reason && detail === had.detail && stalled === had.stalled && revision === had.revision) return;
  useLightactApi.setState({ state: r.state, reason, detail, stalled, project, revision, timelines: r.timelines ?? had.timelines, sections: r.sections ?? had.sections });
  tell(useLightactApi.getState());
}

async function call(name: 'lightactApiStart' | 'lightactApiStatus', args: unknown[] = []): Promise<void> {
  const mine = turn, asked = performance.now();
  try {
    const r = await invoke<Snapshot>(name, args);
    if (mine === turn && wanted) take(r, performance.now() - asked);
  } catch { /* the host did not answer: the next tick asks again */ }
}

/** Starts or stops the link when a LightAct row on this computer came or went. */
function follow(): void {
  const want = holds > 0 || rows().some(rowIsHere);
  if (want === wanted) return;
  wanted = want;
  turn++;
  said = '';
  lastFault = lastStopped = null;
  if (want) void call('lightactApiStart');
  else {
    useLightactApi.setState(OFF);
    useLightactReading.setState({ reading: null });
    void invoke('lightactApiStop').catch(() => {});
  }
}

/** a row may name this computer by its network address, which only the host knows */
async function readAddresses(): Promise<void> {
  if (!rows().some((a) => !isThisComputer(a.host, [])) || performance.now() - addressesAt < ADDRESSES_MS) return;
  addressesAt = performance.now();
  try {
    const r = await invoke<unknown>('netAddresses');
    if (!unsub || !Array.isArray(r)) return;
    useLightactApi.setState({ own: r.map(String) });
    follow();
  } catch { /* asked again later */ }
}

export async function lightactApiTick(): Promise<void> {
  void readAddresses();
  if (!wanted || asking) return;
  asking = true;
  try { await call('lightactApiStatus', [useLightactApi.getState().revision, ...(watchers ? [true] : [])]); } finally { asking = false; }
}

/** Keeps the link up until the end it returns is called. */
export function holdLightactApi(): () => void {
  let on = true;
  holds++;
  if (unsub) follow();
  return () => {
    if (!on) return;
    on = false;
    holds--;
    if (unsub) follow();
  };
}

/** Until the link that was just asked for has said whether LightAct is there, at most `ms` [0.72.1]. */
export async function linkAnswered(ms = 5000): Promise<void> {
  const until = performance.now() + ms, open = () => ['off', 'connecting'].includes(useLightactApi.getState().state);
  while (unsub && wanted && open() && performance.now() < until) {
    await new Promise((r) => setTimeout(r, 100));
    void lightactApiTick();
  }
}

let watchers = 0;
let fast: ReturnType<typeof setInterval> | null = null;
/** While something shows LightAct's own time it is read four times a second. Returns the end of it. */
export function watchLightactTime(): () => void {
  let on = true;
  if (!watchers++) fast = setInterval(() => void lightactApiTick(), WATCH_MS);
  void lightactApiTick();
  return () => {
    if (!on) return;
    on = false;
    if (--watchers || !fast) return;
    clearInterval(fast);
    fast = null;
  };
}

export function startLightactApi(): void {
  if (unsub || !isNative()) return;
  unsub = useSettings.subscribe((s, prev) => {
    if (s.set.transportApps === prev.set.transportApps) return;
    follow();
    void readAddresses();
  });
  timer = setInterval(() => void lightactApiTick(), POLL_MS);
  follow();
  void readAddresses();
}
export function stopLightactApi(): void {
  unsub?.();
  unsub = null;
  if (timer) clearInterval(timer);
  timer = null;
  addressesAt = -Infinity;
  if (wanted) void invoke('lightactApiStop').catch(() => {});
  wanted = false;
  turn++;
  said = '';
  useLightactApi.setState({ ...OFF, own: [] });
  useLightactReading.setState({ reading: null });
}

/** TRY NOW: connect at once instead of waiting out the delay between attempts. */
export function retryLightactApi(): void { if (wanted) void call('lightactApiStart'); }

/** Each set-list song's timeline in the project LightAct has open ([] with none open, or one with no timelines yet: LightAct is opening it). The fillers are apart (fillerMatches). */
export const songMatches = (app: Pick<TransportApp, 'songTimelines'>): SongMatch[] => matchesOf(app, (s) => !s.filler);
/** The same for the fillers: a filler with a timeline of its name has one on a row set to API. */
export const fillerMatches = (app: Pick<TransportApp, 'songTimelines'>): SongMatch[] => matchesOf(app, (s) => !!s.filler);
/** The same for one song or filler. */
export const matchOf = (app: Pick<TransportApp, 'songTimelines'>, id: string): SongMatch | undefined => matchesOf(app, (s) => s.id === id)[0];

/** The section a song's cue trigger fires in the open project; `timelineId`: the timeline that plays for the song, when it is not the one it has now. */
export function cueMatch(app: Pick<TransportApp, 'songTimelines'>, songId: string, cue: string, timelineId = matchOf(app, songId)?.timeline?.id): CueMatch {
  const { project, sections } = useLightactApi.getState();
  return matchCue(cue, sections, timelineId, project?.name || 'the open project');
}

function matchesOf(app: Pick<TransportApp, 'songTimelines'>, which: (s: Song) => boolean): SongMatch[] {
  const { project, timelines } = useLightactApi.getState();
  if (!project || !timelines.length) return [];
  const key = projectKey(project.path);          // '' = not saved yet: it is no file a pick could be kept for
  const set = useApp.getState().songs;
  return matchSongs(set.filter(which).map((s) => ({
    id: s.id, name: s.name, ...pickFor(app.songTimelines?.[s.id], project.path),
    boundId: allSongData().get(s.id)?.lightactPresets?.find((p) => key && projectKey(p.projectPath) === key)?.destination.timelineId ?? null,
  })), timelines, set);
}

/** OSC or API, the row's choice. The API answers on LightAct's own computer only: false when the row's host is another one. */
export function chooseVia(appId: string, via: 'osc' | 'api'): boolean {
  const app = (useSettings.getState().set.transportApps || []).find((a) => a.id === appId);
  if (!app || app.preset !== 'lightact' || (via === 'api' && !rowIsHere(app))) return false;
  if ((app.via ?? 'osc') === via) return true;
  useSettings.getState().updateTransportApp(appId, { via: via === 'api' ? 'api' : undefined });
  log('info', 'transport', `${app.name} · ${via === 'api' ? 'driven over LightAct\'s API from now on: no OSC goes to it' : 'driven over OSC from now on'}`);
  return true;
}

/** The user's timeline for a song in the open project; null = matched by name again. */
export function pickTimeline(appId: string, songId: string, pick: TimelinePick | null): void {
  const { project } = useLightactApi.getState();
  const app = (useSettings.getState().set.transportApps || []).find((a) => a.id === appId);
  if (!project?.path || !app) return;
  useSettings.getState().updateTransportApp(appId, { songTimelines: withPick(app.songTimelines, songId, project.path, pick) });
}
