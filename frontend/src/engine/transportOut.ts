/**
 * TRANSPORT OUT — universal transport control for other apps over OSC.
 * Every play / pause / stop / seek in StruKture (and, per app, a streamed
 * position) is mirrored to the apps enabled in Settings › TRANSPORT:
 * TouchDesigner, Notch, disguise, LightAct, Resolume, QLab… Each app has a
 * preset address map (generic `/strukture/transport/*`, Resolume tempo
 * controller, disguise show control, QLab) that stays editable. A LightAct row
 * set to API gets no OSC at all: lightactApiTransport.ts drives it at the same
 * moments, by timeline id.
 *
 * A STANDBY computer (BACKUP [0.43.0]) runs all of it — it really plays, so its cue cursor and the song its targets
 * played are right by construction — but its sends are held (oscSend) and it writes none of these LOG lines. At a
 * handover the new LIVE computer gets a cue floor: the cues the old one already fired are not fired again.
 */
import { useTransport, now, playRun, rate, RUN_NUDGE_SEC, runsOn } from './clock';
import { outputsHeld } from './backupGate';
import { bpmAt } from './tempoMap';
import { E, onActiveSong } from './state';
import { clockSong } from './transportReading';
import { useSettings } from '@/settings/settings';
import { lightactCueAddr, resolveSongAddress, sendsOverApi, songAddressToken, SONG_TOKEN, TRANSPORT_PRESETS, type CueTrigger, type TransportApp, type TransportCmd, type TransportPreset } from '@/settings/transportPresets';
import { fillerTempo, useFillers } from './fillers';
import { apiCues, apiHalt, apiPlay, apiSeek, followApiRows } from './lightactApiTransport';
import { startSyncLock } from './lightactSync';
import { fmt } from '@/time/smpte';
import { useApp } from '@/store/app';
import { isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { isSendableHost } from './oscHost';
import { withMirror } from './oscMirror';
import { noteOutgoing } from './oscOutgoing';
import { sendOscBatch } from './oscSend';

/**
 * A boolean goes out as an OSC true / false type tag (Notch's transport commands are typed
 * bool); numbers as int (whole) / float, strings as string; `{ f }` / `{ i }` pin the type
 * when the receiver checks it (a whole second to Notch's /notch/transport/time stays a float).
 */
export type OscArg = number | string | boolean | { f: number } | { i: number };
export interface OutPacket { host: string; port: number; address: string; args: OscArg[] }

/** The last packet sent per address and destination, with the app it went to — the network OSC viewer's TRANSPORT list. */
export const lastTransportPackets = new Map<string, OutPacket & { app: string; at: number }>();

export { TRANSPORT_PRESETS };
export type { TransportApp, TransportCmd, TransportPreset };

/** A dedicated timeline may own one app's transport while the other destinations keep following. */
// eslint-disable-next-line no-var
var transportOwners: Set<(app: TransportApp) => boolean> | undefined;
export function registerTransportOwner(owns: (app: TransportApp) => boolean): () => void {
  const owners = transportOwners ?? (transportOwners = new Set());
  owners.add(owns);
  return () => { owners.delete(owns); };
}
export function hasTransportOwner(app: TransportApp): boolean {
  for (const owns of transportOwners ?? []) { try { if (owns(app)) return true; } catch { /* one integration cannot silence other apps */ } }
  return false;
}

/** Argument list for a command under a preset (presets differ in what they expect); `bools` = the app's boolean style. */
export function transportArgs(preset: TransportPreset, cmd: TransportCmd, value: number | string | undefined, bools: 'int' | 'osc' = 'int'): OscArg[] {
  switch (cmd) {
    case 'play': case 'pause': case 'stop':
      if (preset === 'disguise' || preset === 'qlab') return [];
      return preset === 'notch' && bools === 'osc' ? [true] : [1];
    case 'seek': case 'time': {
      const seconds = Number(value) || 0;
      return preset === 'notch' ? [{ f: seconds }] : [seconds];
    }
    case 'bpm': {
      const bpm = Number(value) || 0;
      return [preset === 'resolume' ? Math.max(0, Math.min(1, (bpm - 20) / 480)) : bpm];
    }
    case 'song':
      return [String(value ?? '')];
    case 'layer':
      return [Math.max(0, Math.floor(Number(value) || 0))];
  }
}

/** The layer index a song selects in an app (PER-SONG value), or null when none is typed. */
export function songLayer(app: Pick<TransportApp, 'songValues'>, songId: string | null | undefined): number | null {
  const v = songId && app.songValues ? String(app.songValues[songId] ?? '').trim() : '';
  return /^\d+$/.test(v) ? parseInt(v, 10) : null;
}

/** The song the clock is on (PER-SONG addresses resolve against it) — not a set-list row whose audio still decodes [0.64.0]. */
export function clockSongId(): string | null {
  return clockSong()?.id ?? null;
}

/**
 * The address one command resolves to for an app and a song: a per-song address typed for the
 * action wins over the template (LightAct addresses are editable there too), then `{song}` is
 * filled from the PER-SONG value or the song's name token. '' = not sent.
 */
export function transportAddress(a: TransportApp, cmd: TransportCmd, songId: string | null, nameToken = songId ? songAddressToken(useApp.getState().songs.find((s) => s.id === songId)?.name || '') : ''): string {
  const override = songId ? a.songAddr?.[songId]?.[cmd] : undefined;
  return override !== undefined ? override.trim() : resolveSongAddress((a.addr?.[cmd] || '').trim(), a, songId, nameToken);
}

/** Packets one command produces for every enabled app (empty or unresolved address = skipped). */
export function transportPackets(cmd: TransportCmd, value?: number | string, apps: TransportApp[] = useSettings.getState().set.transportApps || [], songId: string | null = clockSongId()): OutPacket[] {
  const out: OutPacket[] = [];
  // {song} falls back to the song's name token (a set-list song with no value typed still drives a timeline named after it)
  const nameToken = songId ? songAddressToken(useApp.getState().songs.find((s) => s.id === songId)?.name || '') : '';
  for (const a of apps) {
    if (!a.on || a.chase) continue; // TC CHASE: the timecode owns this app, nothing is sent
    if (sendsOverApi(a)) continue;
    if (hasTransportOwner(a)) continue;
    if (!isSendableHost(a.host)) continue; // a host still being typed in Settings
    const address = transportAddress(a, cmd, songId, nameToken);
    if (!address.startsWith('/')) continue;
    if (cmd === 'time' && !a.streamTime) continue;
    const port = Number(a.port) || 9000;
    if (cmd === 'layer') {
      // the value is per app and per song (Notch: the layer index typed for the song)
      const layer = songLayer(a, songId);
      if (layer == null) continue;
      out.push({ host: a.host, port, address, args: transportArgs(a.preset, cmd, layer, a.bools) });
      continue;
    }
    if (cmd === 'stop' && a.preset === 'notch') {
      // Notch has no stop: pause, then reset to time zero
      const pauseAddr = (a.addr?.pause || '').trim();
      if (pauseAddr.startsWith('/')) out.push({ host: a.host, port, address: pauseAddr, args: transportArgs(a.preset, 'pause', undefined, a.bools) });
    }
    out.push({ host: a.host, port, address, args: transportArgs(a.preset, cmd, value, a.bools) });
  }
  return out;
}

export function enabledTransportApps(): TransportApp[] {
  return (useSettings.getState().set.transportApps || []).filter((a) => a.on);
}

// ---------- sending ----------

type Sender = (packets: OutPacket[]) => void;
let sender: Sender | null = null;
let warned = false;

/** Tests inject a sender; the app uses the native OSC batch. */
export function setTransportSender(fn: Sender | null): void {
  sender = fn;
}

function send(sent: OutPacket[]) {
  if (!sent.length) return;
  const packets = withMirror(sent);                       // + a copy of each to the MIRROR viewer when one is set
  const at = Date.now();
  const apps = useSettings.getState().set.transportApps || [];
  for (const p of packets) {
    const app = apps.find((a) => a.host === p.host && (Number(a.port) || 9000) === p.port)?.name || '';
    lastTransportPackets.set(`${p.host}:${p.port}${p.address}`, { ...p, app, at });
  }
  noteOutgoing(packets, 'transport');                     // OSC COMMANDS › OUTGOING
  if (sender) { sender(packets); return; }
  if (isNative()) { sendOscBatch(packets); return; }    // an app it cannot reach is a warn line in the LOG (oscSend)
  if (!warned) { warned = true; log('warn', 'transport', 'transport control needs the desktop app to send OSC — commands are logged only'); }
}

export function sendTransport(cmd: TransportCmd, value?: number | string, quiet = false): number {
  const packets = transportPackets(cmd, value);
  send(packets);
  if (!quiet && packets.length && !outputsHeld('osc')) log('info', 'transport', `→ ${packets.length} app${packets.length === 1 ? '' : 's'} · ${cmd}${value !== undefined ? ` ${typeof value === 'number' ? value.toFixed(2) : value}` : ''}`);
  return packets.length;
}

// ---------- FILLER cues [0.58.0] ----------

/**
 * The address one app gets for a filler's `play` (it starts) or `stop` (it ends) — '' = nothing for this app:
 * - an address typed for the filler (Settings › TRANSPORT › FILLER CUES, the filler's editor: songAddr[id].play — a
 *   Resolume column's connect, a LightAct FILLER timeline's play) — its stop is one typed for it, else a timeline play
 *   address's own …/stop;
 * - PER-SONG: the app's own address when it names {song} — the filler's value or its name token fills it, as a song's
 *   does (FILLER CHILL → /la/playctrl/timeline/fillerchill/play), and the same for its stop;
 * - Notch with PER-SONG and a layer typed for the filler: its play (the layer goes before it, with the song info).
 * Any other app gets nothing: a filler has no timeline of its own there (a QLab GO, a TouchDesigner play would start one).
 */
export function fillerCueAddress(a: TransportApp, fillerId: string, cmd: 'play' | 'stop', nameToken: string): string {
  const own = a.songAddr?.[fillerId];
  if (own?.[cmd] !== undefined) return own[cmd].trim();
  if (cmd === 'stop' && own?.play !== undefined) {
    const play = own.play.trim();
    return /\/play$/.test(play) ? play.replace(/\/play$/, '/stop') : '';
  }
  if (!a.perSong) return '';
  const tpl = (a.addr?.[cmd] || '').trim();
  if (tpl.includes(SONG_TOKEN)) return resolveSongAddress(tpl, a, fillerId, nameToken);
  if (cmd === 'play' && a.preset === 'notch' && songLayer(a, fillerId) != null) return tpl;
  return '';
}

/** An address was typed for this filler on this app (it goes out with TC CHASE on: it names the filler's own target). */
export function fillerCueTyped(a: TransportApp, fillerId: string): boolean {
  return a.songAddr?.[fillerId]?.play !== undefined;
}

/**
 * FILLER [0.58.0]: an app an address is typed for in this filler is handed to it at a punt — the song's pause or stop there
 * (QLab's /stop, Resolume's tempo pause) would undo the filler's own cue. Never LightAct: its pause and stop name the
 * song's timeline (…/timeline/1/pause), and the filler's cue goes out after them, so the song's timeline halts and the
 * filler's plays — handed, a timeline every song shares (PER-SONG off) would play on under the filler's.
 */
function handedTo(a: TransportApp, fillerId: string | null): boolean {
  return !!fillerId && a.preset !== 'lightact' && fillerCueTyped(a, fillerId) && (a.songAddr?.[fillerId]?.play ?? '').trim().startsWith('/');
}

/** The song's stop on this app is aimed at the song's own target (a {song} address, or a stop typed for that song) — never at a filler's cue. */
function songOwnStop(a: TransportApp, songId: string | null | undefined): boolean {
  return (!!songId && a.songAddr?.[songId]?.stop !== undefined) || (a.addr?.stop || '').includes(SONG_TOKEN);
}

/**
 * The packets a filler's start (`play`) or end (`stop`) sends: one per enabled app with an address for it
 * (fillerCueAddress), with the app's own argument for the command. TC CHASE mutes PER-SONG defaults, not a typed address.
 */
export function fillerCuePackets(cmd: 'play' | 'stop', fillerId: string, apps: TransportApp[] = useSettings.getState().set.transportApps || []): OutPacket[] {
  const name = useApp.getState().songs.find((s) => s.id === fillerId)?.name || '';
  const token = songAddressToken(name);
  const out: OutPacket[] = [];
  for (const a of apps) {
    if (!a.on || sendsOverApi(a) || !isSendableHost(a.host) || hasTransportOwner(a)) continue;
    if (a.chase && !fillerCueTyped(a, fillerId)) continue;
    const address = fillerCueAddress(a, fillerId, cmd, token);
    if (!address.startsWith('/')) continue;
    const port = Number(a.port) || 9000;
    // Notch: the layer typed for the filler, right before its play
    const layer = cmd === 'play' && a.perSong ? songLayer(a, fillerId) : null;
    const layerAddr = (a.addr?.layer || '').trim();
    if (layer != null && layerAddr.startsWith('/')) out.push({ host: a.host, port, address: layerAddr, args: transportArgs(a.preset, 'layer', layer, a.bools) });
    out.push({ host: a.host, port, address, args: transportArgs(a.preset, cmd, undefined, a.bools) });
  }
  return out;
}

/** the filler whose start cue went out last (its stop goes out when it ends); module-level like playedSong */
let fillerPlayed: string | null = null;

function sendFillerCue(cmd: 'play' | 'stop', fillerId: string): void {
  if (cmd === 'play') { stopPaused(fillerId); apiPlay(fillerId, 0, 1); } else apiHalt('stop', fillerId);
  const packets = fillerCuePackets(cmd, fillerId);
  send(packets);
  const name = useApp.getState().songs.find((s) => s.id === fillerId)?.name || 'filler';
  if (packets.length && !outputsHeld('osc')) log('info', 'transport', `→ ${packets.length} app${packets.length === 1 ? '' : 's'} · FILLER "${name}" ${cmd === 'play' ? 'cue' : 'stop'} (${[...new Set(packets.map((p) => p.address))].slice(0, 3).join(', ')})`);
}

/** Song identity (name + tempo + the layer it selects) to the apps: on play, on song change, on demand. */
export function sendSongInfo(): void {
  const song = clockSong();
  sendCurrentTempo(now(), true);
  if (song) sendTransport('song', song.name, true);
  // (a FILLER's layer goes with its cue, right before its play [0.58.0])
  if (song && !song.filler) sendTransport('layer', undefined, true);
}

/** Settings › TRANSPORT › TEST: play and stop to every app that is on, a LightAct row set to API too. */
export function sendTestPlay(): void { sendSongInfo(); sendTransport('play'); apiPlay(clockSongId(), now(), useTransport.getState().playing ? rate() : 0); }
export function sendTestStop(): void { sendTransport('stop'); const song = clockSongId(); if (song) apiHalt('stop', song); }

let lastTime = 0;
let lastTempo = '';
let lastFillerTempo = 0;

/**
 * Cue triggers whose time the playhead crossed between `prevT` and `t` (prevT < at ≤ t), for every
 * enabled app that is not chasing timecode (a cue during chase puts LightAct into Ignoring TC) — over OSC only: those of a
 * LightAct row set to API are fired by lightactApiTransport.ts.
 */
export function cueTriggerPackets(prevT: number, t: number, apps: TransportApp[] = useSettings.getState().set.transportApps || [], songId: string | null = clockSongId()): { packets: OutPacket[]; fired: { app: TransportApp; trig: CueTrigger }[] } {
  const out: { packets: OutPacket[]; fired: { app: TransportApp; trig: CueTrigger }[] } = { packets: [], fired: [] };
  if (!songId || !(t > prevT)) return out;
  for (const a of apps) {
    if (!a.on || a.chase || sendsOverApi(a) || !isSendableHost(a.host)) continue;
    for (const trig of a.songCues?.[songId] || []) {
      if (!(trig.at > prevT && trig.at <= t)) continue;
      const address = lightactCueAddr(trig.cue);
      if (!address) continue;
      out.packets.push({ host: a.host, port: Number(a.port) || 9000, address, args: [1] });
      out.fired.push({ app: a, trig });
    }
  }
  return out;
}

/** fired up to here (s), in this run (clock.ts playRun) of this song */
let cueT = 0;
let cueRun = -1;
let cueArmed = false;
let cueSong: string | null = null;
/** Re-arm the cue triggers from the next tick's position (after a seek: a cue jumped over does not fire). */
export function resetCueTriggers(): void { cueArmed = false; }

/** a cue back this far before the floor is a jump back (the floor goes: the cues it crosses fire again, as after any seek) */
const CUE_FLOOR_BACK_SEC = 0.5;
/** the floor holds this long past its second, then goes (a loop or a jump back later fires its cues as always) */
const CUE_FLOOR_HOLD_SEC = 1;
let cueFloor: { songId: string; sec: number } | null = null;

/**
 * BACKUP [0.43.0], a handover's `cues` step: the song second the old LIVE computer had reached when it handed over. A cue
 * at or before it was fired by that computer and is not fired again here; the cues after it fire as the playhead crosses
 * them. No play / pause / stop is sent for the handover: the song the targets play is this computer's own already.
 * Cleared on a song change, on a jump back before it, and a second past it.
 */
export function setCueFloor(f: { songId: string; sec: number } | null): void {
  cueFloor = f && f.songId && Number.isFinite(f.sec) ? { songId: f.songId, sec: f.sec } : null;
}

/** Where the cue triggers stand (the LIVE computer's live state, BACKUP [0.43.0]) and the song whose PER-SONG targets play. */
export function transportCueState(): { songId: string | null; cueT: number; playedSong: string | null } {
  return { songId: cueArmed ? cueSong : null, cueT, playedSong };
}

function sendCurrentTempo(t: number, force = false): void {
  const song = clockSong();
  // a FILLER [0.58.0]: the live tempo its clock follows (a deck's at its pitch, Link's …), to a tenth of a BPM
  const live = fillerTempo();
  if (live == null && song?.filler) return;
  // (the engine's grid is the song before's until it takes the one switched in: the set list's BPM meanwhile)
  const bpm = live ?? (E.A && (!song || !E.songId || E.songId === song.id) ? bpmAt(E.A, t) : song?.bpm);
  if (!bpm) return;
  const value = live != null ? Math.round(live * 10) / 10 : Math.round(bpm * useTransport.getState().rateV) / 100;
  const packets = transportPackets('bpm', value);
  const key = JSON.stringify(packets);
  if (force || key !== lastTempo) { lastTempo = key; send(packets); }
}

/**
 * The cue triggers between two ticks (`t` = the playhead at the frame's start, before the end of the song or a loop's wrap):
 * armed by the first tick after a play, a seek or a song change, from where that run began (a cue exactly there — the top
 * of the song, a loop's IN — still fires), then fired as the playhead crosses them. The run before ends in full first
 * [0.64.0]: up to the song's end or up to a loop's OUT (a cue ON the OUT is what comes after the loop); and one that goes
 * on — a follower's small correction, TEMPO, PLAY after a pause — fires what lies between, and nothing twice.
 */
function cueTick(t: number, playing: boolean): void {
  const song = clockSongId(), run = playRun();
  const end = song === cueSong && run.ended?.id === cueRun && (run.ended.why === 'end' || run.ended.why === 'loop') ? run.ended : null;
  if (end) {
    fireCues(end.why === 'loop' ? end.at - 1e-6 : end.at, song, true);
    cueT = Math.max(cueT, end.at);
    // still armed: the run ended in this very frame, and `t` is its position — the next one is the next tick's
    if (cueArmed && playing) return;
  }
  if (!playing) { cueArmed = false; return; }
  if (cueFloor && (cueFloor.songId !== song || t > cueFloor.sec + CUE_FLOOR_HOLD_SEC || t < cueFloor.sec - CUE_FLOOR_BACK_SEC)) cueFloor = null;
  if (!cueArmed || song !== cueSong || t < cueT - RUN_NUDGE_SEC) {
    if (song !== cueSong || !runsOn(run, cueRun)) cueT = (run.id !== cueRun && t >= run.start && t - run.start <= CUE_ARM_SEC ? run.start : t) - 0.0005;
    cueSong = song; cueRun = run.id; cueArmed = true;
  }
  fireCues(t, song);
}

/** a run that began this long before the tick that arms it was not started by the play or the seek it follows */
const CUE_ARM_SEC = 1;

/** `ended`: the last of a run that ended (the song's end, a loop's OUT) */
function fireCues(to: number, song: string | null, ended = false): void {
  if (!(to > cueT)) return;
  // the handover's floor: what the old LIVE computer fired is not fired again
  const from = cueFloor ? Math.max(cueT, cueFloor.sec) : cueT;
  const { packets, fired } = cueTriggerPackets(from, to, undefined, song);
  cueT = to;
  apiCues(from, to, song, ended);
  if (!packets.length) return;
  send(packets);
  if (!outputsHeld('osc')) for (const f of fired) log('info', 'transport', `→ ${f.app.name} · cue ${f.trig.cue.trim()}${f.trig.name ? ` (${f.trig.name})` : ''} @ ${fmt(f.trig.at)}`);
}

/** Called by the tick loop: streams the position to apps that asked for it (at the OSC send interval). */
export function transportOutTick(t: number, playing: boolean): void {
  // a FILLER [0.58.0] has no position to stream: its tempo follows the live beat (sent when it changes, at most every send interval)
  if (fillerTempo() != null) {
    cueArmed = false;
    const nowMs = performance.now();
    if (nowMs - lastFillerTempo >= (useSettings.getState().set.oscMs || 66)) { lastFillerTempo = nowMs; sendCurrentTempo(t); }
    return;
  }
  cueTick(t, playing);
  if (!playing) return;
  sendCurrentTempo(t);
  const nowMs = performance.now();
  const interval = useSettings.getState().set.oscMs || 66;
  if (nowMs - lastTime < interval) return;
  lastTime = nowMs;
  const packets = transportPackets('time', Math.round(t * 1000) / 1000);
  send(packets);
}

/**
 * The song whose PER-SONG targets last received `play` with no pause / stop since. A song
 * change (FOLLOW, a click) pauses the transport and puts the clock on the new song in the same
 * task, so a pause resolved against the clock's song would land on the NEW song's LightAct
 * timeline and the old timeline would run on. The switch stops the previous song's own
 * targets instead, and pause / stop only ever go to the song that is running. (Module-level
 * so the LIVE computer's live state can say it, BACKUP [0.43.0]; startTransportOut resets it.)
 */
let playedSong: string | null = null;
/** The song that was paused last, until something plays: its LightAct timeline stands, and LightAct goes on drawing it, over the next one's. */
let pausedSong: string | null = null;

/** Before the play of `next` (a song or a filler): the paused song's own LightAct timeline stops, unless it is the one that plays again. (A row on the API does the same: apiPlay.) */
function stopPaused(next: string | null): void {
  const song = pausedSong;
  pausedSong = null;
  if (!song || song === next) return;
  const packets = transportPackets('stop', undefined, enabledTransportApps().filter((a) => a.preset === 'lightact' && a.perSong && songOwnStop(a, song)), song);
  send(packets);
  if (packets.length && !outputsHeld('osc')) log('info', 'transport', `→ ${packets.length} app${packets.length === 1 ? '' : 's'} · stop (the paused song's own target)`);
}

/**
 * Mirror the transport: subscribe to play / pause / seek and the active song.
 * Returns the unsubscribe.
 */
export function startTransportOut(): () => void {
  lastTempo = '';
  fillerPlayed = null;
  // Changes are coalesced per microtask: a seek while playing is pause + play
  // inside one call, and the followers should hear a single seek, not a stop / start.
  let basePlaying = useTransport.getState().playing;
  let basePos = useTransport.getState().posRev;
  let pending = false;
  let toggled = false;
  /** the clock's run at the last look: a follower's small correction goes on from it (LightAct's API) */
  let lastRunId = playRun().id;
  playedSong = pausedSong = null;
  const unsubApi = followApiRows(), unsubLock = startSyncLock();
  const sendPlay = () => { stopPaused(clockSongId()); sendSongInfo(); sendTransport('seek', now(), true); sendTransport('play', undefined); playedSong = clockSongId(); apiPlay(playedSong, now(), rate()); };
  const sendHalt = (cmd: 'pause' | 'stop') => {
    const song = clockSongId();
    // FILLER [0.58.0]: an app an address is typed for in the filler that takes over is handed to it — the song's halt
    // (QLab's /stop, Resolume's tempo pause) would undo the filler's own cue there
    const run = useFillers.getState().running;
    const packets = transportPackets(cmd, undefined, enabledTransportApps().filter((a) => (!a.perSong || playedSong === song) && !handedTo(a, run)), song);
    send(packets);
    if (packets.length && !outputsHeld('osc')) log('info', 'transport', `→ ${packets.length} app${packets.length === 1 ? '' : 's'} · ${cmd}`);
    if (playedSong) apiHalt(cmd, playedSong);
    if (playedSong && cmd === 'pause') pausedSong = playedSong;
    playedSong = null;
  };
  const flush = () => {
    songChanged();
    pending = false;
    const s = useTransport.getState();
    const seeked = s.posRev !== basePos || (toggled && s.playing === basePlaying);
    if (s.playing !== basePlaying) {
      if (s.playing) sendPlay();
      else {
        // at the very end (or start) of the song a stop reads better than a pause
        const t = now();
        sendHalt(t <= 0.01 || t >= s.dur - 0.05 ? 'stop' : 'pause');
      }
    } else if (s.playing && playedSong !== clockSongId()) {
      // the song changed while the show kept running: the new song's targets start (the previous
      // song's were stopped by the song subscription below)
      sendPlay();
    } else if (seeked) {
      sendCurrentTempo(now());
      sendTransport('seek', now(), true);
      // (a filler's timeline runs from its own start)
      if (!clockSong()?.filler) apiSeek(clockSongId(), now(), s.playing ? rate() : 0, !s.playing || (playRun().id !== lastRunId && !runsOn(playRun(), lastRunId)));
    }
    lastRunId = playRun().id;
    // (TEMPO moved: the apps are told to re-locate, but it is the same run — nothing was jumped over)
    if (seeked && playRun().id !== cueRun) resetCueTriggers();
    if (!seeked && s.playing === basePlaying) sendCurrentTempo(now());
    basePlaying = s.playing;
    basePos = s.posRev;
    toggled = false;
  };
  const unsubT = useTransport.subscribe((s, prev) => {
    if (s.playing === prev.playing && s.posRev === prev.posRev && s.rateV === prev.rateV) return;
    if (s.playing !== prev.playing) toggled = true;
    if (!pending) { pending = true; queueMicrotask(flush); }
  });
  let lastSong = clockSongId();
  // songs.ts writes the store in the task that puts the clock on another song; where it does not, the next flush sees it
  const songChanged = () => {
    const id = clockSongId();
    if (id === lastSong) return;
    const prev = lastSong;
    lastSong = id;
    if (playedSong && playedSong === prev) {
      // PER-SONG targets of the song that was running (LightAct: its timeline) stop now — FILLER [0.58.0]: at a punt an
      // app handed to the filler gets this stop only when it is aimed at the song's own target (LightAct: the song's
      // timeline …/stop), never a stop of the whole app (Resolume's tempo pause would undo the filler's cue)
      const run = useFillers.getState().running;
      const halts = (a: TransportApp) => !(run === id && handedTo(a, run)) || songOwnStop(a, prev);
      const packets = transportPackets('stop', undefined, enabledTransportApps().filter((a) => a.perSong && halts(a)), prev);
      send(packets);
      if (packets.length && !outputsHeld('osc')) log('info', 'transport', `→ ${packets.length} app${packets.length === 1 ? '' : 's'} · stop (the previous song's own target)`);
      apiHalt('stop', prev);
      playedSong = null;
    }
    if (id) sendSongInfo();
    if (!pending) { pending = true; queueMicrotask(flush); } // a switch while playing starts the new song's targets
  };
  const unsubA = useApp.subscribe(songChanged);
  // the engine takes a song: its own tempo grid now, and the song itself when it was not the clock's yet
  const unsubE = onActiveSong(() => { if (!pending) { pending = true; queueMicrotask(flush); } });
  // FILLER [0.58.0]: a filler's cue goes out when it really starts (fillers.ts begins it on the engine's switch, whatever
  // row the set list highlights), and its stop when it ends. The start waits one microtask: what the song before it
  // sends on its way out — the PER-SONG stop above (Notch: pause + reset), the pause or stop the transport's halt
  // sends (queued before the filler began) — goes first, and the filler's cue is the last word its apps hear
  let lastRun = useFillers.getState().running;
  const unsubF = useFillers.subscribe((s) => {
    if (s.running === lastRun) return;
    const prev = lastRun;
    lastRun = s.running;
    if (fillerPlayed && fillerPlayed === prev) { sendFillerCue('stop', prev); fillerPlayed = null; }
    const id = s.running;
    if (id) queueMicrotask(() => { if (useFillers.getState().running === id && fillerPlayed !== id) { sendFillerCue('play', id); fillerPlayed = id; } });
  });
  return () => { unsubT(); unsubA(); unsubE(); unsubF(); unsubLock(); unsubApi(); };
}
