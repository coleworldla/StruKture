/**
 * LIGHTACT API — the read-only link while the app runs. It is wanted while a Settings › TRANSPORT row with the LightAct
 * preset is on and its host is this computer: then the native link (LightActApiService) connects to LightAct's API and the
 * page asks it once a second what it read. Nothing here plays, moves or changes anything in LightAct, and OSC goes out as
 * it always did: what the link knows is shown, not used.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import type { TransportApp } from '@/settings/transportPresets';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { allSongData } from './state';
import { apiDownWords, isThisComputer, matchSongs, pickFor, projectKey, withPick, type ApiLink, type ApiSection, type ApiTimeline, type SongMatch, type TimelinePick } from './lightactApi';

const POLL_MS = 1000;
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
type Snapshot = ApiLink & { revision: number; timelines?: ApiTimeline[]; sections?: ApiSection[] };

const OFF = { state: 'off' as const, reason: '', detail: '', stalled: false, project: null, revision: -1, timelines: [], sections: [] };
export const useLightactApi = create<LightactApiState>(() => ({ ...OFF, own: [] }));

let unsub: (() => void) | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let wanted = false;
/** an answer from before the link was last switched on or off is not taken */
let turn = 0;
let asking = false;
let addressesAt = -Infinity;
let said = '';

const rows = () => (useSettings.getState().set.transportApps || []).filter((a) => a.on && a.preset === 'lightact');
export const rowIsHere = (app: Pick<TransportApp, 'host'>): boolean => isThisComputer(app.host, useLightactApi.getState().own);

/** the LOG: connected (with the project), or why not — once per change */
function tell(s: LightactApiState): void {
  const now = s.state === 'connected' ? `connected · ${s.project ? s.project.name || 'a project not saved yet' : 'no project open in LightAct'}` : s.state === 'down' ? `not connected · ${apiDownWords(s.reason, s.detail)}` : '';
  if (!now || now === said) return;
  const lost = said.startsWith('connected') && s.state === 'down';
  said = now;
  log(lost ? 'warn' : 'info', 'lightact', `LIGHTACT API · ${now}`);
}

function take(r: Snapshot | null | undefined): void {
  if (!r || typeof r !== 'object' || !r.state) return;
  const had = useLightactApi.getState();
  const reason = r.reason ?? '', detail = r.detail ?? '', stalled = !!r.stalled, project = r.project ?? null, revision = r.revision ?? -1;
  // asked every second: what is the same draws nothing (the project and the lists only change with the revision)
  if (r.state === had.state && reason === had.reason && detail === had.detail && stalled === had.stalled && revision === had.revision) return;
  useLightactApi.setState({ state: r.state, reason, detail, stalled, project, revision, timelines: r.timelines ?? had.timelines, sections: r.sections ?? had.sections });
  tell(useLightactApi.getState());
}

async function call(name: 'lightactApiStart' | 'lightactApiStatus', args: unknown[] = []): Promise<void> {
  const mine = turn;
  try {
    const r = await invoke<Snapshot>(name, args);
    if (mine === turn && wanted) take(r);
  } catch { /* the host did not answer: the next tick asks again */ }
}

/** Starts or stops the link when a LightAct row on this computer came or went. */
function follow(): void {
  const want = rows().some(rowIsHere);
  if (want === wanted) return;
  wanted = want;
  turn++;
  said = '';
  if (want) void call('lightactApiStart');
  else {
    useLightactApi.setState(OFF);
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
  try { await call('lightactApiStatus', [useLightactApi.getState().revision]); } finally { asking = false; }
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
}

/** TRY NOW: connect at once instead of waiting out the delay between attempts. */
export function retryLightactApi(): void { if (wanted) void call('lightactApiStart'); }

/** Each set-list song's timeline in the project LightAct has open ([] with none open, or one with no timelines yet: LightAct is opening it). The fillers have no timeline of their own here. */
export function songMatches(app: Pick<TransportApp, 'songTimelines'>): SongMatch[] {
  const { project, timelines } = useLightactApi.getState();
  if (!project || !timelines.length) return [];
  const key = projectKey(project.path);          // '' = not saved yet: it is no file a pick could be kept for
  return matchSongs(useApp.getState().songs.filter((s) => !s.filler).map((s) => ({
    id: s.id, name: s.name, ...pickFor(app.songTimelines?.[s.id], project.path),
    boundId: allSongData().get(s.id)?.lightactPresets?.find((p) => key && projectKey(p.projectPath) === key)?.destination.timelineId ?? null,
  })), timelines);
}

/** The user's timeline for a song in the open project; null = matched by name again. */
export function pickTimeline(appId: string, songId: string, pick: TimelinePick | null): void {
  const { project } = useLightactApi.getState();
  const app = (useSettings.getState().set.transportApps || []).find((a) => a.id === appId);
  if (!project?.path || !app) return;
  useSettings.getState().updateTransportApp(appId, { songTimelines: withPick(app.songTimelines, songId, project.path, pick) });
}
