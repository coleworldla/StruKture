/**
 * STRUKTURE SYNC LOCK [0.72.0] — a LightAct row on its API is kept in step with the song. lightactApiTransport.ts starts it with
 * the sound; from then on this compares, four times a second, where LightAct says its timeline stands with where the song is
 * HEARD, and when the two are too far apart LightAct gets one seek to the song.
 *
 * LightAct's API has no command for a timeline's speed, so a seek is the only way to put it right, and every seek shows in the
 * picture as a small jump. So: nothing below FAR_SEC, never on one odd reading, and when three in a row do not hold it is
 * left alone until the next play or jump, and said (LOG, SHOW CHECK). With TEMPO away from 100 % LightAct cannot run as fast
 * as the song: there it is put right only once they are RUN_NUDGE_SEC apart.
 *
 * Never sent: to a timeline somebody paused in LightAct, one LightAct never got a play for, with TC CHASE on (the clock owns it), from a STANDBY.
 */
import { create } from 'zustand';
import { useSettings } from '@/settings/settings';
import { locksSync, sendsOverApi, type TransportApp } from '@/settings/transportPresets';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { fmt } from '@/time/smpte';
import { isStandbyNow, outputsHeld } from './backupGate';
import { heardFollowAt, now, rate, rateIsUnity, RUN_NUDGE_SEC, useTransport } from './clock';
import { useLightactApi, useLightactReading, watchLightactTime, type Reading } from './lightactApiStore';
import { heardAtLanding, lockedTo, movedAt, onStartWaitEnd, putRight, SEEK_LAND_MS, SETTLE_MS } from './lightactApiTransport';

/** further apart than this is put right (three frames at 30 fps; a play or a seek lands within 0.05 s) */
export const FAR_SEC = 0.1;
/** LightAct said nothing for this long */
const SILENT_MS = 1000;
/** a seek whose difference is back this soon did not hold */
const BACK_MS = 3000;
const TRIES = 3;
/** a TEMPO this much away from the last one is another one */
const SPEED_STEP = 0.02;
/** LightAct is asked every 250 ms; two readings nearer than this are one */
const SAME_MS = 50;
/** a timeline this near its end is over */
const END_SEC = 0.1;

/**
 * starting: its play waits for the sound · in: in step · out: put right now, or seen too far apart once · lost: three seeks did not hold ·
 * still: LightAct's timeline does not run · ended: LightAct's timeline is shorter than the song, and over · silent: LightAct does not answer
 */
export type LockPhase = 'starting' | 'in' | 'out' | 'lost' | 'still' | 'ended' | 'silent';
export interface LockState {
  phase: LockPhase;
  /** the song it plays, and how far LightAct is ahead of it (s; null: not known yet) */
  songId: string; off: number | null;
  /** how often it was put right since the play */
  fixes: number;
}
/** The rows the lock holds now, by id; a row is not there while nothing plays. */
export const useSyncLock = create<{ rows: Record<string, LockState> }>(() => ({ rows: {} }));

/** what is remembered between two looks */
interface Memory { songId: string; id: number; moved: number; /** the last reading that was judged */ read: number; far: number; stood: number; fixes: number; failed: number; fixedAt: number; /** StruKture's speed at the last seek */ speed: number; said: Set<string> }
const memory = new Map<string, Memory>();

const nameOf = (id: string) => useApp.getState().songs.find((s) => s.id === id)?.name || 'the song';
const locked = (): TransportApp[] => (useSettings.getState().set.transportApps || []).filter(locksSync);

function show(app: TransportApp, state: LockState | null): void {
  const { rows } = useSyncLock.getState(), had = rows[app.id];
  if (!state) { if (had) useSyncLock.setState({ rows: Object.fromEntries(Object.entries(rows).filter(([id]) => id !== app.id)) }); return; }
  if (had && had.phase === state.phase && had.off === state.off && had.songId === state.songId && had.fixes === state.fixes) return;
  useSyncLock.setState({ rows: { ...rows, [app.id]: state } });
}
function say(app: TransportApp, m: Memory, what: string, words: string): void {
  if (m.said.has(what)) return;
  m.said.add(what);
  log('warn', 'transport', `${app.name} · STRUKTURE SYNC LOCK · ${words}`);
}
const apart = (off: number) => `${Math.abs(off).toFixed(2)} s ${off < 0 ? 'behind' : 'ahead'}`;

function look(app: TransportApp, reading: Reading | null): void {
  const held = lockedTo(app);
  if (!held || !useTransport.getState().playing || isStandbyNow() || outputsHeld('osc')) { memory.delete(app.id); show(app, null); return; }
  if (held === 'starting') { memory.delete(app.id); show(app, { phase: 'starting', songId: '', off: null, fixes: 0 }); return; }
  // (a filler runs on its own: there is no song to hold it to)
  if (useApp.getState().songs.some((s) => s.id === held.forId && s.filler)) { show(app, null); return; }
  let m = memory.get(app.id);
  // a play, a jump or a cue: from the beginning
  if (!m || m.id !== held.id || m.songId !== held.forId || m.moved !== movedAt()) {
    m = { songId: held.forId, id: held.id, moved: movedAt(), read: -Infinity, far: 0, stood: 0, fixes: 0, failed: 0, fixedAt: -Infinity, speed: 1, said: new Set() };
    memory.set(app.id, m);
  }
  const mem = m, wall = performance.now();
  const is = (phase: LockPhase, off: number | null = null) => show(app, { phase, songId: held.forId, off, fixes: mem.fixes });
  if (!reading || wall - reading.at > SILENT_MS) {
    m.far = 0;
    if (wall - m.moved > SILENT_MS) { is('silent'); if (reading) say(app, m, 'silent', 'LightAct does not say where it is'); }
    return;
  }
  // what LightAct said before it did the last play or seek says nothing
  if (reading.at < m.moved + SETTLE_MS) return;
  // (the page can meet the same one twice: one odd reading is not two)
  if (Math.abs(reading.at - m.read) < SAME_MS) return;
  const at = reading.by.get(held.id), link = useLightactApi.getState();
  if (!at) return;
  const length = link.timelines.find((t) => t.id === held.id)?.duration ?? 0;
  const heard = heardFollowAt(wall), song = heard.pos + held.ahead;
  if (heard.holdSec > 0) return;                                 // the song just jumped, and is not heard there yet
  m.read = reading.at;
  if (at.state !== 'playing') {
    m.far = 0;
    if (length > 0 && (at.time >= length - END_SEC || song >= length - END_SEC)) { is('ended'); return; }
    if (++m.stood < 2) return;
    is('still');
    say(app, m, 'still', `"${held.name}" does not run in LightAct while the song plays: it is left as it is. PAUSE and PLAY in StruKture start it again`);
    return;
  }
  m.stood = 0;
  if (length > 0 && song >= length - END_SEC) { is('ended'); return; }
  const off = at.time + (wall - reading.at) / 1000 - song;
  const unity = rateIsUnity(), limit = unity ? FAR_SEC : RUN_NUDGE_SEC;
  if (Math.abs(off) - (reading.slack ?? 0) / 1000 <= limit) {
    m.far = 0;
    if (m.failed && wall - m.fixedAt > BACK_MS) m.failed = 0;
    is('in', off);
    return;
  }
  // (at another TEMPO than the one LightAct could not follow it may well hold)
  if (m.failed && Math.abs(rate() - m.speed) > SPEED_STEP) { m.failed = 0; m.said.delete('lost'); }
  if (m.failed >= TRIES) {
    is('lost', off);
    say(app, m, 'lost', `"${held.name}" does not stay in step (${apart(off)}): it was put right ${TRIES} times and is left as it is until the next play or jump${unity ? '' : ', or until TEMPO changes: LightAct plays at its own speed, and TEMPO is not at 100 %'}`);
    return;
  }
  is('out', off);
  const way = Math.sign(off);
  if (m.far !== way) { m.far = way; return; }                    // once is no proof
  m.far = 0;
  const time = Math.max(0, heardAtLanding(SEEK_LAND_MS) + held.ahead);
  if (!putRight(app, time, rate())) return;
  m.failed = wall - m.fixedAt < BACK_MS ? m.failed + 1 : 1;
  m.fixes++;
  m.fixedAt = wall;
  m.speed = rate();
  m.moved = movedAt();
  is('out', off);
  log('info', 'transport', `${app.name} · STRUKTURE SYNC LOCK · "${nameOf(held.forId)}" was ${apart(off)}: put right @ ${fmt(now())}`);
}

let unwatch: (() => void) | null = null;
function follow(): void {
  const apps = locked(), want = apps.length > 0 && useTransport.getState().playing;
  for (const id of Object.keys(useSyncLock.getState().rows)) if (!apps.some((a) => a.id === id)) { memory.delete(id); show({ id } as TransportApp, null); }
  if (want && !unwatch) unwatch = watchLightactTime();
  if (!want && unwatch) { unwatch(); unwatch = null; }
  for (const app of apps) look(app, useLightactReading.getState().reading);
}

/** While TRANSPORT OUT runs. Returns the stop. */
export function startSyncLock(): () => void {
  memory.clear();
  useSyncLock.setState({ rows: {} });
  const offs = [
    useSettings.subscribe((s, prev) => { if (s.set.transportApps !== prev.set.transportApps) follow(); }),
    // (after TRANSPORT OUT has sent what the press means: it does that in a microtask of its own)
    useTransport.subscribe((s, prev) => { if (s.playing !== prev.playing) queueMicrotask(() => queueMicrotask(follow)); }),
    useLightactReading.subscribe((s) => { for (const app of locked()) look(app, s.reading); }),
  ];
  onStartWaitEnd(follow);
  follow();
  return () => { onStartWaitEnd(() => {}); offs.forEach((off) => off()); unwatch?.(); unwatch = null; memory.clear(); useSyncLock.setState({ rows: {} }); };
}

/** The switch on the row. False: the row is not on LightAct's API. */
export function setSyncLock(appId: string, on: boolean): boolean {
  const app = (useSettings.getState().set.transportApps || []).find((a) => a.id === appId);
  if (!app || app.preset !== 'lightact' || app.via !== 'api') return false;
  if ((app.syncLock === true) === on) return true;
  useSettings.getState().updateTransportApp(appId, { syncLock: on || undefined });
  log('info', 'transport', `${app.name} · STRUKTURE SYNC LOCK ${on ? 'on: LightAct starts with the sound and is kept in step with the song' : 'off: LightAct runs free after a play'}`);
  return true;
}

/** How the lock stands on a row that has it, in words. */
export function lockWords(appId: string): string {
  const s = useSyncLock.getState().rows[appId];
  if (!s) return useTransport.getState().playing ? 'on, but nothing of this song plays in LightAct' : 'on, waits for PLAY';
  switch (s.phase) {
    case 'starting': return 'waits for the sound';
    case 'in': { const ms = Math.round((s.off ?? 0) * 1000); return ms ? `IN STEP · ${Math.abs(ms)} ms ${ms < 0 ? 'behind' : 'ahead'}` : 'IN STEP'; }
    case 'out': return s.off === null ? '…' : `${apart(s.off)}, being put right`;
    case 'lost': return `does not stay in step${s.off === null ? '' : ` · ${apart(s.off)}`}`;
    case 'still': return 'LightAct\'s timeline does not run';
    case 'ended': return 'LightAct\'s timeline is over';
    default: return 'LightAct does not answer';
  }
}

/** The line beside the switch: how the lock stands, or why it does nothing. */
export const lockLine = (app: TransportApp): string => (app.chase ? 'not needed: TC CHASE is on, and the timecode holds LightAct' : app.syncLock === true ? lockWords(app.id) : 'off');

/** How LightAct stands with the song, for other programs: the WEB REMOTE's state and get_transport [0.72.1]. */
export interface LockReading {
  /** off: the switch is off · chase: TC CHASE holds LightAct instead · waiting: for PLAY · idle: the song plays and nothing of it does in LightAct (no timeline, not connected, a filler, a STANDBY) · else as in LockPhase */
  phase: LockPhase | 'off' | 'chase' | 'waiting' | 'idle';
  /** how far LightAct is ahead of what is heard (s, minus = behind); null: not known. Up to half a second old after a jump */
  offSec: number | null;
  /** how often it was put right since the play or jump */
  fixes: number;
  /** the LightAct timeline that plays for the song */
  timeline: string | null;
  /** the words beside the switch in Settings › TRANSPORT */
  words: string;
}
/** null: no LightAct row is driven over the API. Of several, the one the lock holds. */
export function lockReading(): LockReading | null {
  const apps = (useSettings.getState().set.transportApps || []).filter((a) => a.on && sendsOverApi(a));
  const app = apps.find(locksSync) ?? apps[0];
  if (!app) return null;
  const s = locksSync(app) ? useSyncLock.getState().rows[app.id] : undefined, held = s && lockedTo(app);
  return {
    phase: app.chase ? 'chase' : app.syncLock !== true ? 'off' : s?.phase ?? (useTransport.getState().playing ? 'idle' : 'waiting'),
    offSec: s?.off == null ? null : Math.round(s.off * 1000) / 1000,
    fixes: s?.fixes ?? 0,
    timeline: held && held !== 'starting' ? held.name : null,
    words: lockLine(app),
  };
}

/** What a readout of LightAct's own time says of who holds the two together. */
export const ownTimeHelp = (app: TransportApp): string => locksSync(app)
  ? 'STRUKTURE SYNC LOCK is on: when the two are more than 0.1 s apart, LightAct is moved to where the song is.'
  : `Only shown: nothing is corrected by it. The two run free after a play, a few hundredths of a second apart; ${sendsOverApi(app) ? 'STRUKTURE SYNC LOCK keeps them together, and ' : ''}TC CHASE locks LightAct to the frame.`;
