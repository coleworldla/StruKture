/**
 * BACKUP STRUKTURE [0.43.0] — what the page knows of the pair, as backupNative last heard it from the host, with the
 * readiness list and the top bar's chip built from it (§3.2, §3.6). A leaf: zustand and erased type imports only, so the
 * chip, Settings › BACKUP, SHOW CHECK and the MCP read it without pulling the engine in (the showCheckStore rule). The
 * chip object is replaced only when its text, tone, dot or help changed; the QUIET countdown ticks in `countdownMs`.
 *
 * `<host>` is the other computer's sanitized name from the authenticated session; with none it reads "the LIVE
 * computer" / "the other computer". It may appear here (the UI, its hovers), never in SHOW CHECK findings or MCP free text.
 */
import { create } from 'zustand';
import type { BackupDesignation, BackupRole, BackupStatus, BackupVeto, StandbyReadiness } from './backupProtocol';

export interface PeerView {
  host: string; designation: BackupDesignation; role: string; version: string; build: string;
  heardAgoMs: number | null; pageHz: number; armed: boolean; inSync: boolean; compat: string;
}
export type ReadinessKey = 'paired' | 'versions' | 'show' | 'songs' | 'analysis' | 'stems' | 'transport' | 'outputs'
  | 'devices' | 'decks' | 'arena' | 'armed' | 'page' | 'backup';
export interface ReadinessItem { key: ReadinessKey; tone: 'ok' | 'wait' | 'bad' | 'info'; text: string; help: string }
export interface BackupChipState {
  visible: boolean; text: string; tone: 'ok' | 'warn' | 'bad' | 'idle'; dot: 'ok' | 'warn' | 'bad' | null;
  countdownMs: number | null; help: string; aria: string;
}
/** what this page adds to the host's word: its show's name, its frame rate, what it held itself, whether it plays */
export interface BackupLocal {
  showName: string; pageHz: number; pageHidden: boolean; playing: boolean;
  heldPage: { osc: number; dmx: number; midi: number };
  /** the title of a song by id (the readiness names the song it waits for) */
  titles: Record<string, string>;
  /** X7: the LIVE computer's Arena, read here read-only (backupLive keeps it) — null while the LIVE computer has none connected */
  arena: { connected: boolean } | null;
}
export interface BackupView {
  native: boolean; enabled: boolean; designation: BackupDesignation; role: BackupRole;
  epoch: number; watch: string; quietMs: number; limitMs: number; cause: string; veto: string; armed: boolean; armWhyNot: string;
  inSync: boolean; compat: string; peer: PeerView | null; lastTakeover: { atWallMs: number; cause: string } | null;
  holds: Record<'osc' | 'dmx' | 'midi' | 'audio', boolean>; held: { osc: number; dmx: number; timecode: number; midi: number };
  follower: { locked: boolean; errMs: number | null };
  /** backupFiles (P2) publishes it */
  ownReadiness: StandbyReadiness | null;
  readiness: ReadinessItem[]; chip: BackupChipState; status: BackupStatus | null;
  confirm: { action: 'takeover' | 'anyway' | 'newtoken' | null; firstAt: number; reason: string };
  rev: number;
  /** QUIET: ms until the limit (limit − quiet), else null — ticks at 10 Hz beside a chip object that stays */
  countdownMs: number | null;
  /** the last pairing refusal the host reported (an event), until a session is up */
  refusal: '' | 'auth' | 'busy' | 'designation';
  /** SHOW CHECK › ACKNOWLEDGE of a takeover (its atWallMs): the chip stops saying TOOK OVER */
  tookOverAckedAt: number | null;
  /** wall ms since the copy has been behind the LIVE computer's revision (null = in step) */
  behindSinceMs: number | null;
  local: BackupLocal;
}

const HIDDEN: BackupChipState = Object.freeze({ visible: false, text: '', tone: 'idle', dot: null, countdownMs: null, help: '', aria: '' }) as BackupChipState;

function initial(): BackupView {
  return {
    native: false, enabled: false, designation: 'MAIN', role: 'off', epoch: 0, watch: 'none', quietMs: 0, limitMs: 3000, cause: '', veto: '',
    armed: false, armWhyNot: '', inSync: false, compat: 'unknown', peer: null, lastTakeover: null,
    holds: { osc: false, dmx: false, midi: false, audio: false }, held: { osc: 0, dmx: 0, timecode: 0, midi: 0 },
    follower: { locked: false, errMs: null }, ownReadiness: null, readiness: [], chip: HIDDEN, status: null,
    confirm: { action: null, firstAt: 0, reason: '' }, rev: 0, countdownMs: null, refusal: '', tookOverAckedAt: null, behindSinceMs: null,
    local: { showName: '', pageHz: 0, pageHidden: false, playing: false, heldPage: { osc: 0, dmx: 0, midi: 0 }, titles: {}, arena: null },
  };
}

export const useBackup = create<BackupView>(() => initial());

// ---------- words ----------

/** "the LIVE computer" / "the other computer" when no session names the peer */
export function backupHost(v: Pick<BackupView, 'peer'>, fallback: 'live' | 'other' = 'other'): string {
  const h = v.peer?.host?.trim();
  return h || (fallback === 'live' ? 'the LIVE computer' : 'the other computer');
}

/** The veto's sentence (§1.4.10): the LOG, the chip and SHOW CHECK say the same. */
export function backupVetoSentence(veto: BackupVeto | string): string {
  switch (veto) {
    case 'main-heard': return 'it still hears the MAIN on the show network — only the link between the two computers is down';
    case 'deaf': return 'it hears nothing of the show network — its own cable or firewall';
    case 'adapter-down': return 'its own network adapter is down';
    case 'public': return 'Windows moved its network to Public, and nothing from the MAIN has come through it since';
    default: return '';
  }
}

/**
 * A STANDBY not armed since StruKture started here: the host reports `armedSinceMs` only while it is armed, so a
 * disarm is told by its reason (show-changed, versions, off …) — not yet in step is never armed.
 */
export function neverArmed(st: Pick<BackupStatus, 'armed' | 'armWhyNot'>): boolean {
  return !st.armed && (!st.armWhyNot || st.armWhyNot === 'never-live' || st.armWhyNot === 'not-in-sync');
}

/** Why a STANDBY is not armed, as a clause. */
export function backupArmWhyNotSentence(code: string): string {
  switch (code) {
    case 'never-live': return 'it has not heard the LIVE computer this session';
    case 'not-in-sync': return 'never in step for 10 s';
    case 'versions': return 'the versions differ';
    case 'show-changed': return 'the show changed on the MAIN';
    case 'page': return 'its page is not running';
    case 'off': return 'BACKUP is off';
    case 'token': return 'the pair token changed';
    default: return code ? code : 'not in step yet';
  }
}

/**
 * The takeovers a STANDBY makes by itself — the ones SHOW CHECK asks an ACKNOWLEDGE of (showChecks/derive.ts keeps the
 * same set): a TAKE OVER or RECLAIM by hand is the operator's own, so the chip says no TOOK OVER for it.
 */
export const BACKUP_SELF_TAKEOVER: ReadonlySet<string> = new Set(['quiet', 'page', 'showLost', 'link', 'bye']);

/** This computer's own takeover of this term that the chip still says (LIVE · TOOK OVER) — null after RECLAIM, a takeover by hand or ACKNOWLEDGE. */
export function tookOverNow(v: Pick<BackupView, 'role' | 'epoch' | 'status' | 'tookOverAckedAt'>): NonNullable<BackupStatus['lastTakeover']> | null {
  const t = v.status?.lastTakeover;
  return v.role === 'live' && t && t.epoch === v.epoch && BACKUP_SELF_TAKEOVER.has(t.cause) && v.tookOverAckedAt !== t.atWallMs ? t : null;
}

/** Why the other computer took over, or this one did, as a clause after "(" — the LOG's words. */
export function backupCauseWords(cause: string): string {
  switch (cause) {
    case 'quiet': return 'it went quiet';
    case 'page': return 'its window stopped';
    case 'showLost': return 'its window reloaded with no show open';
    case 'link': return 'it lost the show network';
    case 'bye': return 'it quit';
    case 'forced': return 'TAKE OVER by hand';
    case 'handover': return 'a hand-over';
    case 'handoverFailed': return 'it did not go LIVE after the hand-over';
    default: return cause || 'a takeover';
  }
}

const roleWord = (r: string): string => (r === 'live' ? 'LIVE' : r === 'standby' ? 'STANDBY' : r === 'ambiguous' ? 'NOT LIVE' : r === 'boot' ? 'finding' : r ? r.toUpperCase() : '—');
/** 12044 → "12 044" */
export const groupDigits = (n: number): string => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;
/** bytes as the readiness says them: 712 MB, 1.2 GB */
export function backupBytes(n: number): string {
  if (!(n > 0)) return '0 MB';
  if (n < 1048576) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1073741824) return `${Math.round(n / 1048576)} MB`;
  return `${(n / 1073741824).toFixed(1)} GB`;
}
/** about how long a copy takes at its rate: "about 50 s", "about 1 min 30 s" ('' without a rate) */
export function backupEta(bytes: number, rateBps: number): string {
  if (!(bytes > 0) || !(rateBps > 0)) return '';
  const s = Math.max(1, Math.round(bytes / rateBps));
  if (s < 60) return `about ${s} s`;
  const m = Math.floor(s / 60), r = s % 60;
  return `about ${m} min${r ? ` ${r} s` : ''}`;
}
const hhmm = (ms: number): string => { const d = new Date(ms); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };

// ---------- the readiness list (§3.6) ----------

const HELP: Record<ReadinessKey, string> = {
  paired: 'The two computers prove to each other that they hold the same pair token (Settings › BACKUP › PAIRING) — only a paired pair copies the show or takes over.',
  versions: 'Both computers should run one StruKture build. Another release or build copies the show and arms, with a warning; a StruKture whose data formats differ (the show file, the analysis cache, the routing evaluator, the lanes feed or the BACKUP protocol) copies nothing and never takes over by itself.',
  show: 'Every change made on the LIVE computer is copied here within a second or two; this says how far the copy has come.',
  songs: 'Each song of the set needs its audio on this computer; what it lacks is copied from the LIVE computer, file by file.',
  analysis: 'While BACKUP is on this computer plays the LIVE computer\'s analysis of every song (its beat grid and sections), so keys land at the same times.',
  stems: 'The stems the show points at, copied at the LIVE computer\'s own bytes.',
  transport: 'This computer plays along in silence, following where the LIVE computer\'s music is heard; a takeover moves no position.',
  outputs: 'While this computer stands by every output is held: OSC, DMX, timecode, MIDI and its music. They open at a takeover.',
  devices: 'The audio, LTC and MIDI devices the show names must exist on this computer for a takeover to sound.',
  decks: 'Only the LIVE computer talks to the CDJs; a STANDBY listens.',
  arena: 'The LIVE computer\'s Resolume Arena, read here without changing it, so a takeover arms RESOLUME LIVE at once with ADOPT — no clip launched twice.',
  armed: 'A STANDBY takes over by itself only once it has been in step for 10 s this session.',
  page: 'A window that is minimised, asleep or stopped follows slowly or not at all.',
  backup: 'What the computer standing by reported: whether it would take over cleanly if this one stopped now.',
};
const item = (key: ReadinessKey, tone: ReadinessItem['tone'], text: string): ReadinessItem => ({ key, tone, text, help: HELP[key] });

/** the other computer's first reason not to be armed, as the LIVE computer reads its readiness */
function peerFirstReason(st: BackupStatus): string {
  const p = st.peer;
  const r = p?.readiness;
  if (!p) return 'it is not heard';
  if (p.pageHz > 0 && p.pageHz < 10) return `its page runs at ${Math.round(p.pageHz)} Hz`;
  if (st.compat === 'refused') return 'the versions differ';
  if (!r) return 'it has not reported yet';
  if (r.waitingFull) return 'it waits to copy the new show until it is stopped';
  if (r.files.left > 0 || !r.complete) return 'it is still copying the show';
  if (!r.locked) return 'its transport is not in step';
  return 'it has not been in step for 10 s yet';
}

/** The readiness list from the host's status and this page's own report (STANDBY) — or what the BACKUP reports (LIVE). */
export function buildReadiness(v: Pick<BackupView, 'status' | 'ownReadiness' | 'follower' | 'refusal' | 'behindSinceMs' | 'local' | 'peer'>, nowMs = Date.now()): ReadinessItem[] {
  const st = v.status;
  if (!st || !st.enabled) return [];
  const host = backupHost(v);
  const p = st.peer;
  const out: ReadinessItem[] = [];
  const up = !!st.session?.up && !!p?.paired;
  const other = st.designation === 'MAIN' ? 'BACKUP' : 'MAIN';

  if (up) out.push(item('paired', 'ok', `Paired with ${host} (${roleWord(p!.role)})`));
  else if (v.refusal === 'auth') out.push(item('paired', 'bad', `Not paired — ${host}'s token differs: SET TOKEN here`));
  else if (v.refusal === 'busy') out.push(item('paired', 'bad', 'A third computer has the token — only one pair works: make a NEW TOKEN'));
  else if (v.refusal === 'designation') out.push(item('paired', 'bad', `Not paired — both computers are set to ${st.designation}: set one of them to ${other}`));
  else if (p?.heard) out.push(item('paired', 'wait', `Pairing with ${host}…`));
  else out.push(item('paired', 'bad', 'No other computer found'));

  if (up && p) {
    if (st.compat === 'same') out.push(item('versions', 'ok', `Same StruKture: ${p.version} build ${p.build}`));
    else if (st.compat === 'warn') out.push(item('versions', 'info', `${host} runs ${p.version} build ${p.build} — the show is copied, but install one build on both`));
    else if (st.compat === 'refused') out.push(item('versions', 'bad', `${host} runs another StruKture (schema ${p.sch ?? '?'}) — nothing is copied and this computer never takes over by itself`));
    else out.push(item('versions', 'wait', 'Comparing the two StruKture versions…'));
  }

  if (st.role === 'live') {
    if (up && p && p.role !== 'live') {
      const r = p.readiness;
      if (p.pageHz > 0 && p.pageHz < 10) out.push(item('backup', 'bad', `${host}'s page runs at ${Math.round(p.pageHz)} Hz`));
      else if (p.armed) out.push(item('backup', 'ok', `${host} stands by, ARMED${p.inSync ? ', in step' : ''}`));
      else if (r && (r.files.left > 0 || !r.complete) && !r.waitingFull) out.push(item('backup', 'wait', `${host} stands by, copying`));
      else out.push(item('backup', 'bad', `${host} is not armed: ${peerFirstReason(st)}`));
    }
    return out;
  }
  if (st.role !== 'standby') return out;

  // ---------- STANDBY ----------
  const own = v.ownReadiness;
  const live = backupHost(v, 'live');
  const rev = st.mirror?.rev ?? 0, applied = st.mirror?.appliedRev ?? 0;
  if (own?.waitingFull) out.push(item('show', 'bad', `${live} opened another show — the copy follows when this computer is stopped`));
  else if (!st.mirror?.showId || (applied === 0 && rev > 0)) out.push(item('show', 'wait', 'Copying the show…'));
  else if (applied >= rev) out.push(item('show', 'ok', `Same show: ${v.local.showName || 'the show'} · change ${groupDigits(rev)}`));
  else {
    const lag = rev - applied;
    const behind = v.behindSinceMs !== null ? nowMs - v.behindSinceMs : 0;
    out.push(behind >= 5000 ? item('show', 'bad', `${plural(lag, 'change')} behind for ${Math.round(behind / 1000)} s`) : item('show', 'wait', `${plural(lag, 'change')} on ${lag === 1 ? 'its' : 'their'} way`));
  }

  if (own) {
    const copying = own.files.left > 0;
    const eta = backupEta(own.files.bytesLeft, st.files?.rateBps ?? 0);
    const lacking = (w: 'audio' | 'analysis' | 'stems') => own.missing.filter((m) => m.what.includes(w));
    const noAudio = lacking('audio');
    if (own.songsReady >= own.songs && !noAudio.length) out.push(item('songs', 'ok', `${own.songs} of ${own.songs} songs ready`));
    else if (copying) { const n = Math.max(1, own.songs - own.songsReady); out.push(item('songs', 'wait', `Copying ${plural(n, 'song')} — ${backupBytes(own.files.bytesLeft)} to go${eta ? ` (${eta})` : ''}`)); }
    else out.push(item('songs', 'bad', `${plural(noAudio.length || Math.max(1, own.songs - own.songsReady), 'song')} ${(noAudio.length || own.songs - own.songsReady) === 1 ? 'has' : 'have'} no audio here${noAudio.length ? `: ${noAudio.map((m) => m.title).join(', ')}` : ''}`));

    const noAn = lacking('analysis');
    if (!noAn.length) out.push(item('analysis', 'ok', `Every song plays ${live}'s analysis`));
    else if (copying) out.push(item('analysis', 'wait', `Copying ${noAn.length} ${noAn.length === 1 ? 'analysis' : 'analyses'}`));
    else { const first = noAn.find((m) => m.songId === own.current.songId) ?? noAn[0]; out.push(item('analysis', 'bad', `${first.title} is waiting for ${live}'s analysis`)); }

    const noStems = lacking('stems');
    if (!noStems.length) out.push(item('stems', 'ok', own.stemsTotal != null ? `${groupDigits(own.stemsHere ?? own.stemsTotal)} of ${groupDigits(own.stemsTotal)} stems` : 'Every stem the show uses is here'));
    else if (copying) out.push(item('stems', 'wait', `Copying stems — ${backupBytes(own.files.bytesLeft)} to go`));
    else out.push(item('stems', 'bad', `Stems of ${noStems[0].title} missing${noStems.length > 1 ? ` (and of ${plural(noStems.length - 1, 'other song')})` : ''}`));
  }

  const cur = own?.current;
  const curTitle = cur?.songId ? (v.local.titles[cur.songId] || own?.missing.find((m) => m.songId === cur.songId)?.title || 'the song') : '';
  if (cur && cur.songId && !cur.ready && cur.why === 'unknown-song') out.push(item('transport', 'bad', `Not following — ${live} plays a song this show does not have`));
  else if (cur && cur.songId && !cur.ready) out.push(item('transport', 'wait', `Loading ${curTitle}…`));
  else if (p && !p.playing && !v.local.playing) out.push(item('transport', 'ok', `Stopped like ${live}`));
  else if (v.follower.locked) out.push(item('transport', 'ok', `Following — ${Math.round(Math.abs(v.follower.errMs ?? 0))} ms`));
  else out.push(item('transport', 'wait', `Catching up with ${live}${v.follower.errMs != null ? ` — ${Math.round(Math.abs(v.follower.errMs))} ms off` : ''}`));

  const held = (st.held?.osc ?? 0) + (st.held?.dmx ?? 0) + (st.held?.timecode ?? 0) + v.local.heldPage.osc + v.local.heldPage.dmx + v.local.heldPage.midi;
  if (st.standbyAudio === 'silent' && st.muteAvailable === false) out.push(item('outputs', 'info', 'The window could not be muted — the music\'s gain stays at 0'));
  else if (st.standbyAudio === 'live') out.push(item('outputs', 'ok', `Outputs held — ${groupDigits(held)} held · music and LTC play here (STANDBY AUDIO LIVE)`));
  else out.push(item('outputs', 'ok', `Outputs held silent — ${groupDigits(held)} held`));

  if (own) {
    const d = own.devices;
    if (!d.audioOut) out.push(item('devices', 'bad', 'Settings › AUDIO › Output device is not on this computer'));
    else if (d.ltcOut === false) out.push(item('devices', 'bad', 'Settings › TIMECODE › LTC OUT device is not on this computer'));
    else if (d.midiOut === false) out.push(item('devices', 'bad', 'Settings › MIDI › MIDI out is not on this computer'));
    else {
      const here = ['Audio out', ...(d.ltcOut ? ['LTC out'] : []), ...(d.midiOut ? ['MIDI out'] : [])];
      out.push(item('devices', 'ok', `${here.length > 1 ? `${here.slice(0, -1).join(', ')} and ${here[here.length - 1]}` : here[0]} ${here.length > 1 ? 'are' : 'is'} here`));
    }
    if (own.deckSync === 'listening') out.push(item('decks', 'ok', 'DECK SYNC listens only — the players see one StruKture'));
    else if (own.deckSync === 'joined') out.push(item('decks', 'bad', 'DECK SYNC on this computer has joined the players — two StruKtures talk to the CDJs'));
  }
  const arena = v.local.arena;
  if (arena) out.push(arena.connected ? item('arena', 'ok', 'Arena connected here — read only until a takeover') : item('arena', 'wait', `Connecting to ${live}'s Arena…`));

  if (st.armed) out.push(item('armed', 'ok', 'ARMED — takes over after 3 s of quiet'));
  else if (st.inSync) out.push(item('armed', 'wait', `In step for ${Math.min(10, Math.floor((st.inSyncForMs ?? 0) / 1000))} s of 10`));
  else if (neverArmed(st)) out.push(item('armed', 'bad', 'Never armed this session — it does not take over by itself'));
  else out.push(item('armed', 'bad', `Not armed — ${backupArmWhyNotSentence(st.armWhyNot)}`));

  const hz = Math.round(v.local.pageHz);
  if (v.local.pageHidden) out.push(item('page', 'bad', 'This window hit an error and is hidden — it still follows; reload it when the show allows'));
  else if (hz < 10) out.push(item('page', 'bad', `This page runs at ${hz} Hz — keep the window visible and the computer plugged in`));
  else out.push(item('page', 'ok', `This page runs at ${hz} Hz`));
  return out;
}

// ---------- the chip (§3.2) ----------

const chip = (text: string, tone: BackupChipState['tone'], dot: BackupChipState['dot'], help: string, countdownMs: number | null = null): BackupChipState =>
  ({ visible: true, text, tone, dot, countdownMs, help, aria: `BACKUP: ${text}` });

/** The chip for a view: hidden while BACKUP is off; its help a full sentence with no time in it. */
export function buildChip(v: Pick<BackupView, 'native' | 'enabled' | 'designation' | 'role' | 'watch' | 'quietMs' | 'limitMs' | 'veto' | 'armed' | 'armWhyNot' | 'peer' | 'status' | 'ownReadiness' | 'readiness' | 'tookOverAckedAt' | 'epoch'>): BackupChipState {
  if (!v.native || !v.enabled || v.role === 'off') return HIDDEN;
  const host = backupHost(v);
  const peerLive = v.peer?.role === 'live';
  if (v.role === 'live' && peerLive) return chip('TWO LIVE', 'bad', null, 'Both computers say LIVE — outputs go out twice. The one with the older term stands down as soon as the two hear each other — at the same term, the BACKUP; check the network between them.');
  if (v.watch === 'handover') return chip('HANDOVER…', 'warn', null, 'The show changes computer at an agreed instant 0.3 s from the click.');
  if (v.role === 'boot') return chip('HELD · FINDING', 'idle', null, 'BACKUP holds this computer\'s outputs while it finds the other computer — a few seconds.');
  // the button by its own name: RECLAIM on the MAIN (D8) — only a MAIN boots AMBIGUOUS
  if (v.role === 'ambiguous') return chip('NOT LIVE · TAKE OVER?', 'bad', null, `Nobody here is sure who is LIVE: the BACKUP may have taken over and cannot be heard. Check the network; ${v.designation === 'MAIN' ? 'RECLAIM' : 'TAKE OVER'} (click) makes this computer LIVE.`);
  const firstNotOk = v.readiness.find((r) => r.tone === 'bad' || r.tone === 'wait');
  if (v.role === 'live') {
    const t = tookOverNow(v);
    if (t) {
      const from = t.fromHost || host;
      // RECLAIM is the MAIN's button: on the MAIN the other computer simply stands by again
      const after = v.designation === 'BACKUP' ? `RECLAIM on ${from} once it is back and in step.` : `${from} stands by again once it is back.`;
      return chip(`LIVE · TOOK OVER ${hhmm(t.atWallMs)}`, 'warn', null, `This computer took over from ${from} (${backupCauseWords(t.cause)}). ${after}`);
    }
    const heard = !!v.status?.peer?.heard;
    if (heard && v.peer?.armed) return chip('LIVE · BACKUP ARMED', 'ok', null, `This computer runs the show. ${host} stands by, in step, and takes over if this one goes quiet for 3 s.`);
    if (heard) return chip('LIVE · BACKUP NOT ARMED', 'warn', null, `${host} stands by but would not take over yet: ${v.status ? peerFirstReason(v.status) : 'it is not in step yet'}. Click for the list.`);
    return chip('LIVE · NO BACKUP', 'warn', null, 'BACKUP is on but no backup computer is heard. If this computer stops, nothing takes over.');
  }
  // STANDBY
  const live = backupHost(v, 'live');
  if (v.watch === 'quiet' || v.watch === 'due') {
    // a takeover is promised only when one would come: armed, and no veto standing
    if (!v.armed) return chip('QUIET · NOT ARMED', 'bad', 'warn', `${live} is not heard. This computer is not armed, so it does not take over by itself — TAKE OVER by hand if the show must go on from here.`);
    const left = Math.max(0, v.limitMs - v.quietMs);
    const veto = backupVetoSentence(v.veto);
    return chip(`QUIET ${(left / 1000).toFixed(1)} s`, 'warn', 'warn', veto ? `${live} is not heard. This computer does not take over while ${veto}; it takes over the moment that clears.`
      : `${live} is not heard. At 3 s of quiet this computer takes over.`, left);
  }
  if (v.watch === 'vetoed' || v.watch === 'unarmed') {
    const why = v.watch === 'vetoed' ? backupVetoSentence(v.veto) : 'it is not armed — it does not take over by itself';
    return chip('NOT TAKING OVER', 'bad', null, `${live} is quiet but this computer does not take over: ${why}. TAKE OVER by hand if the show must go on from here.`);
  }
  if (v.armed) return chip('STANDBY · ARMED', 'idle', 'ok', `Outputs held silent. ${live} is LIVE; this computer follows it and takes over after 3 s of quiet.`);
  const own = v.ownReadiness;
  if (own && own.songs > 0 && (own.files.left > 0 || own.songsReady < own.songs) && !own.waitingFull) {
    const left = Math.max(0, own.songs - own.songsReady);
    return chip(`STANDBY · COPYING ${own.songsReady}/${own.songs}`, 'idle', 'warn', `Outputs held silent. Copying the show from ${live}: ${left ? plural(left, 'song') : 'the last files'} to go.`);
  }
  // a readiness line as a clause: "Copying 3 songs…" → "copying 3 songs…" (a name or a SHOUTED word keeps its case)
  const clause = (t: string) => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
  const reason = v.armWhyNot && v.armWhyNot !== 'not-in-sync' ? backupArmWhyNotSentence(v.armWhyNot) : firstNotOk ? clause(firstNotOk.text) : backupArmWhyNotSentence(v.armWhyNot);
  return chip('STANDBY · NOT ARMED', 'warn', null, `Outputs held silent. It would NOT take over yet: ${reason}.`);
}

const sameChip = (a: BackupChipState, b: BackupChipState) => a.visible === b.visible && a.text === b.text && a.tone === b.tone && a.dot === b.dot && a.help === b.help;

// ---------- updates (backupNative, P1's follower, P2's readiness, P4's confirms, P5's acknowledge) ----------

/** Fold a change into the view: the peer, the readiness, the chip (kept when it shows the same) and the countdown. */
export function patchBackup(patch: Partial<BackupView>, nowMs = Date.now()): void {
  const prev = useBackup.getState();
  const next: BackupView = { ...prev, ...patch, local: patch.local ? { ...prev.local, ...patch.local } : prev.local };
  const st = next.status;
  if (patch.status !== undefined) {
    const p = st?.peer;
    next.peer = p && (p.heard || p.paired) ? { host: p.host, designation: p.designation, role: p.role, version: p.version, build: p.build, heardAgoMs: p.heardAgoMs, pageHz: p.pageHz, armed: p.armed, inSync: p.inSync, compat: st!.compat } : null;
    const behind = !!st && st.role === 'standby' && !!st.mirror?.showId && st.mirror.appliedRev < st.mirror.rev;
    next.behindSinceMs = behind ? prev.behindSinceMs ?? nowMs : null;
    if (st?.session?.up) next.refusal = '';
  }
  const items = buildReadiness(next, nowMs);
  next.readiness = items.length === prev.readiness.length && items.every((r, i) => r.key === prev.readiness[i].key && r.tone === prev.readiness[i].tone && r.text === prev.readiness[i].text) ? prev.readiness : items;
  const c = buildChip(next);
  next.chip = sameChip(c, prev.chip) ? prev.chip : c;
  next.countdownMs = next.role === 'standby' && (next.watch === 'quiet' || next.watch === 'due') ? Math.max(0, next.limitMs - next.quietMs) : null;
  next.rev = prev.rev + 1;
  useBackup.setState(next, true);
}

/** A status from the host (the poll, or a Settings call's answer): every field the view takes from it. */
export function applyBackupStatus(st: BackupStatus, nowMs = Date.now()): void {
  const { local, role } = useBackup.getState();
  const pageHeld = local.heldPage;
  patchBackup({
    // X19's listen (the first switch-on, every output as it was): the view keeps its word of the role
    status: st, native: true, enabled: !!st.enabled, designation: st.designation, role: !st.enabled ? 'off' : st.role === 'listen' ? role : st.role, epoch: st.epoch,
    watch: st.watch, quietMs: st.quietMs, limitMs: st.limitMs || 3000, cause: st.cause, veto: st.veto, armed: st.armed,
    armWhyNot: String(st.armWhyNot ?? ''), inSync: st.inSync, compat: st.compat,
    lastTakeover: st.lastTakeover ? { atWallMs: st.lastTakeover.atWallMs, cause: st.lastTakeover.cause } : null,
    held: { osc: (st.held?.osc ?? 0) + pageHeld.osc, dmx: (st.held?.dmx ?? 0) + pageHeld.dmx, timecode: st.held?.timecode ?? 0, midi: pageHeld.midi },
  }, nowMs);
}

/** P2 (backupFiles): this STANDBY's own readiness. */
export function setOwnReadiness(r: StandbyReadiness | null): void { patchBackup({ ownReadiness: r }); }
/** P1 (backupFollow): how well the transport follows. */
export function setBackupFollower(f: { locked: boolean; errMs: number | null }): void {
  const prev = useBackup.getState().follower;
  const errMs = f.errMs == null || !Number.isFinite(f.errMs) ? null : Math.round(f.errMs);   // whole ms: the view moves no more often than it reads
  if (prev.locked === f.locked && prev.errMs === errMs) return;
  patchBackup({ follower: { locked: f.locked, errMs } });
}
/** P4: the two-click confirm under way (TAKE OVER, ANYWAY, NEW TOKEN). */
export function setBackupConfirm(c: BackupView['confirm']): void { patchBackup({ confirm: { ...c } }); }
/** P5: SHOW CHECK › ACKNOWLEDGE of a takeover. */
export function ackBackupTakeover(atWallMs: number): void { patchBackup({ tookOverAckedAt: atWallMs }); }

/** Tests: back to the start. */
export function resetBackupStoreForTest(): void { useBackup.setState(initial(), true); }
