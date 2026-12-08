/**
 * BEAT GATES [0.42.0] — the edge engine: once per frame (tick.ts, through gateRuntime.gateFrame) it advances every gated
 * route's latch on its clock (the song's grid, or a DECK· route's deck), and returns the edges to send — an opening, a
 * closing — in the order they happened. It owns every latch and is the only writer of gateViews (gateState.ts). It never
 * imports routing.ts at runtime: it is handed the gated routes and a reader, and gateRuntime.ts sends what it returns.
 *
 * Every opening has an index, counted song-wide (a beat number, a bar, a phrase, a section, a REPEAT step, an event's
 * rank, a live pulse's count), and a latch fires an index only when it is above the highest one fired since the last
 * real break (D8): continuous play and a follower's nudge fire every index crossed, oldest first (X25); a seek fires
 * none it jumps over but the one it lands on; a loop wrap is folded in, the edges just before its end left to the wrap
 * (N3). The song's breaks come from the playhead journal (playheadJournal.ts), never from guessing at positions — but for
 * a clock moved by a path nothing records, which re-arms where it lands; a deck's from the jumps its CDJ-3000 tells (the
 * native side compares its position packets), and on a player that tells none from DECK SYNC's words.
 *
 * A clock that stops closes its gates at once: the song's in a microtask of the pause's own task (a seek or a TEMPO move
 * never), a deck's on the frame it stops, is not heard for a second or loses its grid. Every close goes to the wire its
 * opening went to (X2: the views read closed before the edges leave).
 */
import type { Mapping } from './routing';
import { RISE_OPEN, RISE_REARM, gateDeckName, type CompiledGate, type GateCarries, type GateTrigger } from './routeGate';
import { gateViews, type GateClosedWhy, type GateEdge, type GateEdgeWhy, type GateWire } from './gateState';
import { deckBeatGrid, firstLineFromBar, gridPos, gridPosMemo, gridSec, lineAt, lineOfNum, songBeatGrid, type BeatGrid } from './songGrid';
import { SAME_POS_SEC, resetPlayheadJournalForTest, startPlayheadJournal, takeJumps, type PlayheadJump } from './playheadJournal';
import { NO_EVENTS, deckHitEvents, eventIndexAt, kickEvents, laneEvents, wordEvents, type EventList } from './gateEvents';
import { rate as clockRate, useTransport } from './clock';
import { E, allSongData } from './state';
import { songSwitchingIn } from './transportReading';
import { deckPlayhead, type DeckClockReading, type DeckSel } from './deckWave';
import { deckEssEvents } from './deckEssentia';
import { DECK_STALE_MS } from './deckFollow';
import { noteGateEdges } from './machineHealth';
import { isBlackout } from './perform';
import { clearLogOnce, logOnce } from '@/log/log';
import { useApp } from '@/store/app';
import type { Section } from './analysis';
import type { DeckVisual } from './deckVisual';
import type { Lyrics, LyricWord } from './lyricsTypes';

export const LAND_TOL_SEC = 0.02;    // an edge this close before a landing counts as at it ("within one frame", D8)
export const NUDGE_MAX_SEC = 0.5;    // a 'deck' / 'chase' re-seek up to this is a nudge: continuous
export const JUMP_GUARD_SEC = 0.25;  // an unrecorded position change beyond this is a seek
export const DECK_JUMP_SEC = 0.15;   // on a player that tells no jumps, a deck position off its run by more than this is one
export const WORD_SLACK_SEC = 0.05;  // a DECK SYNC word's own error: its position packet up to 30 ms old, its way to the page
/** a CDJ-3000 sends its position every 30 ms: a jump it tells happened up to one packet before the packet that showed it */
export const PACKET_SEC = 0.03;
/** a player's status packet comes every 200 ms: on one without position packets its PLAYING runs that long past a stop */
export const STATUS_SEC = 0.2;
/** two DECK SYNC words' ways to the page apart: how much earlier than a told jump a fire can have gone out for it (P1) */
export const STAND_IN_SLACK_MS = 40;
/** DECK SYNC words this far apart (a failed poll waits 1000 ms) say nothing of what the deck did between them */
export const SPARSE_WORD_MS = 300;
export const STALL_GAP_MS = 100;     // a frame this long after the last one is a stall (= MASK_GAP_MS, machineHealth.ts)
/** X25: openings crossed in one frame of continuous play or a nudge fire oldest first, at most this many per route */
export const MAX_FIRES_PER_FRAME = 4;
/** X29: an opening a loop wrap cuts below this is not sent at all */
export const MIN_WINDOW_SEC = 0.005;

export interface GateRouteInput { m: Mapping; cg: CompiledGate; sig: string; overridden: boolean; missing: boolean }
export interface GateReader {
  /** RESPONSE, then INT rounding on an OSC INT route */
  shape(m: Mapping, x: number): number;
  /**
   * the route's source at song second `sec` (routeVal) — at an opening on a deck's grid `deck` is that deck clock's own
   * reading: a DECK· source of that deck reads there (deckSourceValOn), not at the deck's status
   */
  input(m: Mapping, sec: number, deck?: DeckClockReading): number;
  /** where an opening of this route goes now; null = nowhere */
  wire(m: Mapping): GateWire | null;
  /** why wire(m) is null: 'no-output' (MIDI output None or not connected), 'bad-address' (a NOTE address that does not parse), else 'between' */
  noWire?(m: Mapping): GateClosedWhy;
}
export type GateSink = (edges: GateEdge[]) => void;

// ---------- clocks ----------

/**
 * P1 at a deck's landing: an opening fired since `sinceMs` (performance.now()) at or past `fromSec` less `slack` stands in
 * for the opening the deck landed on, which is then counted, not sent — where a CDJ-3000 told the deck jumped from (it
 * fired where the deck never played: a quantized jump's beat, a loop's wrap; within one packet while it played, strictly
 * past where it stood), or, on a player that tells none, where it landed (the clock had run ahead of the deck, or the deck
 * went back over beats that fired).
 */
interface StandIn { sinceMs: number; fromSec: number; slack: number }
/**
 * what a clock did since its last frame (D8): resumed, landed (nothing more than `tol` before `at` fires — LAND_TOL_SEC
 * unless said), re-armed or re-anchored where it is (AHEAD moved a deck's: nothing it crosses fires, nothing fires twice),
 * or wrapped a loop
 */
type Break = { kind: 'none' } | { kind: 'resume'; at: number } | { kind: 'land'; at: number; tol?: number; standIn?: StandIn } | { kind: 'rearm' }
  | { kind: 'anchor' } | { kind: 'loop'; from: number; at: number; loopB: number };
const NONE: Break = { kind: 'none' };
const REARM: Break = { kind: 'rearm' };
const ANCHOR: Break = { kind: 'anchor' };

/** why a clock is closed (each one a GateClosedWhy and a GateEdgeWhy) */
type ClockWhy = 'stopped' | 'switching' | 'no-song' | 'no-grid' | 'deck-stopped' | 'deck-no-grid';
/** one clock in one frame: open or closed (and why), its grid and position, and its break */
interface ClockFrame {
  open: boolean;
  why: ClockWhy | null;
  /** what it runs on: the song and its grid, or a deck's player and track — a change re-arms */
  key: string;
  grid: BeatGrid | null;
  /** the position (song or track seconds) */
  sec: number;
  /** how far latches step this frame: the song clock stops LAND_TOL_SEC short of a loop's end (N3) */
  stepTo: number;
  rate: number;
  brk: Break;
  /** a deck clock's visual (DECK·HIT's hits) */
  visual: DeckVisual | null;
  /** heard: the song's always; a deck's while it plays on air, or with no mixer to say (deckPlayhead) */
  audible: boolean;
}
/**
 * DECK SYNC's word on a deck: where it stood (track seconds, no AHEAD), when that came, and whether it played; `pkt` is
 * where a CDJ-3000's last position packet put it (`sec` less its run on since, while PLAYING)
 */
interface DeckSaid { sec: number; at: number; playing: boolean; pkt: number }
/** a clock's last frame */
interface ClockMemo { open: boolean; key: string; sec: number; nowMs: number }
/** a deck clock's last frame: DECK SYNC's last word and jump count, its AHEAD, whether the deck jumped since its clock last ran, where its runs start */
interface DeckMemo extends ClockMemo {
  said: DeckSaid | null;
  /** the jump count its CDJ-3000 told last (null: none told) */
  seq: number | null;
  /** the AHEAD in its position (s) */
  ahead: number;
  /** since its clock last ran the deck never jumped: its CDJ-3000 told none — or, on a player that tells none, every word ran on from the one before (ranOn) */
  unmoved: boolean;
  /**
   * while the clock is closed, where the deck's next run starts (track seconds): where it stood — a PAUSED word with none
   * before it, or two in a row at one place (a PLAYING word's place is run on; a CDJ-3000's packet is not) — or where a
   * jump landed; kept while it only plays on from there
   */
  from: number | null;
  /** `from` is where a jump its CDJ-3000 told landed: within one position packet */
  fromJump: boolean;
  /** where it stood before its clock last opened: a start from there again is a CUE back, however short the play */
  cue: number | null;
  /** a CDJ-3000 whose packets say whether it moves, its clock closed: where it first stood since (F2) */
  stand: number | null;
  /** its clock closed on the word that told a jump (a CUE, or a jump while it played whose next packet had not come yet) */
  jumpOpen: boolean;
}

let songMemo: ClockMemo | null = null;
const deckMemos = new Map<string, DeckMemo>();

/** each grid an identity of its own, for a clock's key */
const gridIds = new WeakMap<BeatGrid, number>();
let gridSerial = 0;
function gridId(g: BeatGrid | null): number {
  if (!g) return 0;
  let id = gridIds.get(g);
  if (id === undefined) { id = ++gridSerial; gridIds.set(g, id); }
  return id;
}

const loopBreak = (j: PlayheadJump): Break => ({ kind: 'loop', from: j.from, at: j.to, loopB: j.loopB ?? j.from });
const moved = (j: PlayheadJump) => Math.abs(j.to - j.from) > SAME_POS_SEC;

/** the frame's jumps in order — a follower's nudge is continuous, a wrap a loop (after a landing, a landing), anything else a landing */
function reduceJumps(jumps: readonly PlayheadJump[]): Break {
  let brk: Break = NONE;
  for (const j of jumps) {
    if (!moved(j)) continue;
    if ((j.why === 'deck' || j.why === 'chase' || j.why === 'mirror') && Math.abs(j.to - j.from) <= NUDGE_MAX_SEC) continue;
    brk = brk.kind === 'none' && j.why === 'loop' ? loopBreak(j) : { kind: 'land', at: j.to };
  }
  return brk;
}

/** the song's grid the GATE log line names: logged once a song, cleared once it has one */
let noGridSong: string | null = null;
function noteNoGrid(id: string | null): void {
  if (id === noGridSong) return;
  if (noGridSong) clearLogOnce(`gate-no-grid:${noGridSong}`);
  noGridSong = id;
  if (!id) return;
  const name = useApp.getState().songs.find((s) => s.id === id)?.name ?? id;
  logOnce('warn', 'routing', `gate-no-grid:${id}`, `GATE · "${name}" has no beat grid — its gated routes stay closed until it is analysed`);
}

/**
 * The song clock (D2), once per frame: closed while the transport is not playing (a scrub pauses it), while a song
 * switches in, with no song or no grid. Its break: closed → open folds the jumps in as an open clock does — a play
 * elsewhere lands, and so does a wrap after it — else resumes at the play's own place (the frame comes after it); open
 * → open re-arms on a new song or grid, else folds the jumps in; a position change no path recorded beyond
 * JUMP_GUARD_SEC lands (a clock standing still is no jump).
 */
function songClock(): ClockFrame {
  const fr = F!;
  if (fr.song) return fr.song;
  const t = useTransport.getState();
  const A = E.A, id = E.songId;
  const grid = A && id ? songBeatGrid(A) : null;
  const why: ClockWhy | null = !t.playing ? 'stopped' : songSwitchingIn() !== null ? 'switching' : !A || !id ? 'no-song' : !grid ? 'no-grid' : null;
  noteNoGrid(A && id && !grid ? id : null);
  const key = `${id ?? ''}|${gridId(grid)}`;
  const sec = fr.sec;
  const loopB = t.loopOn && t.loopA != null && t.loopB != null && t.loopB > t.loopA ? t.loopB : null;
  const stepTo = loopB !== null && sec < loopB ? Math.min(sec, loopB - LAND_TOL_SEC) : sec;
  const open = why === null;
  const m = songMemo;
  let brk: Break = NONE;
  if (open && m) {
    if (!m.open) {
      // a play after frames ran heads the batch (playheadJournal.ts): where the run starts exactly — this frame's sec ran on
      const at = fr.jumps[0]?.why === 'play' ? fr.jumps[0].to : sec;
      brk = reduceJumps(fr.jumps);
      if (brk.kind === 'none') brk = m.key === key ? { kind: 'resume', at } : { kind: 'land', at };
    } else if (m.key !== key) brk = REARM;
    else if (fr.overflow) brk = { kind: 'land', at: sec };
    else if (fr.jumps.length) brk = reduceJumps(fr.jumps);
    else {
      const d = sec - m.sec, expected = ((fr.nowMs - m.nowMs) / 1000) * clockRate();
      if (d < -JUMP_GUARD_SEC || d - expected > JUMP_GUARD_SEC) brk = { kind: 'land', at: sec };
    }
  }
  songMemo = { open, key, sec, nowMs: fr.nowMs };   // (the journal says where the song moved)
  settleFireFloor(open, brk, id, sec);
  return (fr.song = { open, why, key, grid, sec, stepTo, rate: clockRate(), brk, visual: null, audible: true });
}

/**
 * The deck got from one of DECK SYNC's words to the next by playing on or standing still, no jump: never back, and no
 * further than it can have played between them at its pitch — whatever either says of PLAYING, as the player's status
 * packet lags its position packets — each within WORD_SLACK_SEC. A player without position packets says a paused deck
 * stands at the start of the beat it stands in, and runs a PLAYING one on until its next status (ProDjLinkService::
 * positionAt): given its grid (`floor`), a PAUSED word back to the line of the beat the deck stood in a status packet
 * before, or a word after a PAUSED one anywhere up to the next line, is no jump either.
 */
function ranOn(a: DeckSaid, b: DeckSaid, rate: number, floor: BeatGrid | null): boolean {
  let lo = a.sec, hi = a.sec;
  if (floor) {
    if (!b.playing) { const j = lineAt(floor, a.sec - (a.playing ? STATUS_SEC * rate : 0)); if (j >= 0) lo = Math.min(lo, floor.sec[j]); }
    if (!a.playing) { const j = lineAt(floor, a.sec); if (j + 1 < floor.sec.length) hi = Math.max(hi, floor.sec[j + 1]); }
  }
  return b.sec >= lo - WORD_SLACK_SEC && b.sec <= hi + ((b.at - a.at) / 1000) * rate + WORD_SLACK_SEC;
}

/**
 * A deck's clock (D2), per selector, lazily per frame: closed while the deck is stopped, not heard for DECK_STALE_MS or
 * its position unknown, or has no grid. Its position is DECK· sources' own (AHEAD included while playing), but a break
 * starts where the deck is (track seconds). A CDJ-3000 plays as the newer of its status's last change and its position
 * packets' says (deckClockPlays, DeckPlayhead.clock) — its status can tell a PLAY or a PAUSE up to 200 ms late: a PAUSED
 * status stops it at once, packets that move on after it (a PLAY not told yet) play it, packets that stand after a PLAYING
 * one (a CUE, a PAUSE not told yet) stop it within one packet; its position runs on from its last packet while it plays,
 * AHEAD included. DECK· sources themselves read the status — but for an opening on this clock, whose value is read where
 * the clock has the deck (valueOf).
 *
 * A CDJ-3000 tells its jumps (DjJump: the native side compares its position packets). A new one lands where its packet put
 * the deck, within one packet (PACKET_SEC): none of the openings it jumped over fire (D8), the one it landed on does — unless
 * an opening fired around the jump at or past where the deck jumped from stands in for it (P1: the run reached a beat the
 * deck jumped away from, a quantized hot cue or a loop's wrap; so a jump pressed within a packet after a beat fired can
 * lose the one it lands on). A jump's own packet cannot tell whether the deck plays on from where it landed, so a word that
 * tells one before the next packet came closes the clock without sending: a CUE stands there and its next PLAY starts from
 * the cue (its beat fires once the deck plays), a jump while playing moves on a packet later and lands as an open clock
 * does. A word off its run with no jump told lands where it says, as on a player that tells none. A player without
 * position packets, or a deck DECK SYNC › MIX hears, tells none: a word off its run (ranOn), or any word after a gap of
 * SPARSE_WORD_MS, with the position off its run by more than DECK_JUMP_SEC lands where the word says, LAND_TOL_SEC and no
 * further back — none at all on a player that counts beats, whose word after a jump is the start of the beat it is in — so
 * the beat it landed on can be lost, and is never sent when the gate already fired there or past it (a clock run ahead, a
 * loop gone round).
 *
 * Closed → open starts where the run started (`from`: where the deck stood or a jump put it; else the word before) — as a
 * resume (nothing fired fires again) unless the deck jumped since its clock last ran, a CDJ-3000 stood away from where it
 * stopped (a jog, a drag, a needle search too slow to be told: F2) or, with exact positions, starts from its cue again (a
 * CUE back, however short its play), else as a landing. Open → open re-arms on another deck or track, re-anchors where it
 * reads on another AHEAD (nothing it crosses fires, nothing fires twice), and lands on a jump.
 */
function deckClock(sel: DeckSel): ClockFrame {
  const fr = F!;
  const name = `deck:${sel}`;
  const hit = fr.decks.get(name);
  if (hit) return hit;
  const h = deckPlayhead(sel, fr.nowMs);
  const d = h?.d;
  const ck = h?.clock;
  const grid = h?.v ? deckBeatGrid(h.v) : null;
  // a CDJ-3000 plays as deckClockPlays says (DeckPlayhead.clock), any other deck as its status says
  const why: ClockWhy | null = !h || !ck!.playing || d!.positionKnown === false || (d!.seenAgeMs ?? 0) > DECK_STALE_MS ? 'deck-stopped' : !grid ? 'deck-no-grid' : null;
  const key = h ? `${d!.player}|${h.vKey ?? ''}` : '';
  const pos = h ? ck!.pos : 0;
  const rate = d ? 1 + (Number.isFinite(d.pitchPercent) ? d.pitchPercent : 0) / 100 : 1;
  const ahead = h ? ck!.aheadSec : 0;
  const open = why === null;
  const m = deckMemos.get(name);
  const mo = h?.motion ?? null;
  // a CDJ-3000's word: where its last position packet put it, run on while it plays (DECK SYNC's runs on while the status says PLAYING)
  const age = d && d.precise && d.positionAgeMs != null ? (Math.max(0, d.positionAgeMs) / 1000) * rate : null;
  const pkt = !d ? 0 : mo ? mo.pkt : d.positionSec - (age !== null && d.playing ? age : 0);
  const said: DeckSaid | null = h && d!.positionKnown !== false ? { sec: pkt + (age !== null && ck!.playing ? age : 0), at: h.at, playing: ck!.playing, pkt } : null;
  const same = !!m && m.key === key;
  const prev = same ? m!.said : null;
  const J = h?.jump ?? null;
  // a CDJ-3000 tells its jumps; another player's are read from the words — an older one's count beats (ProDjLinkService::positionAt)
  const coarse = !!d && !d.precise && !d.mix;
  const jumped = !!J && same && m!.seq !== null && J.seq !== m!.seq;
  const word = !!prev && !!said && ranOn(prev, said, rate, coarse ? grid : null);
  const ran = J ? !jumped : word;
  const moved = J ? jumped : !!prev && !!said && !ran;
  // stood: a PAUSED word with none before it, or where the word before put the deck — a PLAYING one's place is run on, but
  // a CDJ-3000's packet is where the deck was; one whose packets say whether it moves stands wherever a new word puts it while they do not
  const stood = !!said && !said.playing && (!prev || (said.at !== prev.at && (!!mo || ((!prev.playing || !!d!.precise) && Math.abs(said.sec - prev.pkt) <= SAME_POS_SEC))));
  const landAt = J ? J.toSec : said ? said.sec : pos;
  // the first packet of a PLAY that moved less than three quarters of the run still stands (ProDjLinkService::notePosition):
  // a stand of such a CDJ-3000 at most one packet's run ahead of where it stood is where it stood, not a move
  const creep = stood && !!mo && same && m!.from !== null && said!.sec >= m!.from && said!.sec - m!.from <= PACKET_SEC * Math.max(1, rate) + 0.002;
  const from = !said ? null : moved ? landAt : stood ? (creep ? m!.from : said.sec) : same ? m!.from : null;
  const fromJump = !!said && (moved ? !!J : !stood && same && m!.fromJump);
  // F2: where such a CDJ-3000 first stood once its clock closed — standing away from there by more than a word's error (a
  // jog, a drag, a needle search too slow to be told a jump) moved it: its next PLAY lands, so the beats it plays again fire
  const stand = open || !mo ? null : same && m!.stand !== null ? m!.stand : stood ? said!.sec : null;
  const strayed = stand !== null && stood && Math.abs(said!.sec - stand) > WORD_SLACK_SEC;
  // a jump told on the word that closed its clock: a jump while it played whose next packet had not come yet (deckClockPlays),
  // a CUE
  const jumpOpen = !open && !!mo && (jumped ? !!m!.open : same && m!.jumpOpen);
  // how far before where it landed a beat still counts as landed on: a told jump's packet (and its whole milliseconds); none
  // on a player that counts beats — after a jump it says the start of the beat it is in, wherever in that beat the deck is (P2)
  const tol = J ? PACKET_SEC * Math.max(1, rate) + 0.002 : coarse ? 0 : LAND_TOL_SEC;
  // P1: what fired around a told jump (early by AHEAD at most) where the deck jumped from — or, on a player that tells none,
  // anything that fired where it landed
  const standIn: StandIn = J ? { sinceMs: J.at - (tol + ahead) * 1000 - STAND_IN_SLACK_MS, fromSec: J.fromSec, slack: tol } : { sinceMs: -Infinity, fromSec: landAt, slack: tol };
  let cue = same ? m!.cue : null;
  let brk: Break = NONE;
  if (open && m) {
    if (!m.open) {
      const at = from ?? prev?.sec ?? pos;
      const back = !!d!.precise && cue !== null && Math.abs(at - cue) <= SAME_POS_SEC;
      cue = m.from ?? at;
      if (ran && m.unmoved && !back) brk = { kind: 'resume', at };
      else if (fromJump && m.jumpOpen) {
        // the word that told the jump closed the clock: the packets moved on through it, or from the packet after it (a jump
        // while it played, or from a stand into PLAY; one packet may be lost), and it lands as an open clock does — else it
        // stood there (a CUE, its PLAY within one word) and starts from it
        const playedOn = !!J && !!mo && mo.moving && mo.since - J.at <= 2.5 * PACKET_SEC * 1000;
        brk = playedOn ? { kind: 'land', at, tol, standIn } : { kind: 'land', at, tol };
        if (playedOn) cue = null;
      } else if (fromJump) {
        // a jump while its clock was closed: the deck stood where it jumped from, nothing it fired since
        brk = { kind: 'land', at, tol, standIn: { ...standIn, slack: -SAME_POS_SEC } };
      } else brk = { kind: 'land', at };
    } else if (m.key !== key) brk = REARM;
    else if (m.ahead !== ahead) brk = ANCHOR;
    else {
      const off = Math.abs(pos - m.sec - ((fr.nowMs - m.nowMs) / 1000) * rate) > DECK_JUMP_SEC;
      if (J ? jumped : !!prev && !!said && (!ran || said.at - prev.at > SPARSE_WORD_MS) && off) {
        brk = { kind: 'land', at: landAt, tol, standIn };
        cue = null;
      } else if (J && !!prev && !!said && !word && off) {
        // a CDJ-3000's word off its run with no jump told: where it says, as on a player that tells none
        brk = { kind: 'land', at: said.sec, tol: LAND_TOL_SEC, standIn: { sinceMs: -Infinity, fromSec: said.sec, slack: LAND_TOL_SEC } };
        cue = null;
      }
    }
  }
  deckMemos.set(name, {
    open, key, sec: pos, nowMs: fr.nowMs, said, seq: J ? J.seq : same ? m!.seq : null, ahead,
    unmoved: open || (ran && same && (m!.open || m!.unmoved) && !strayed), from: open ? null : from, fromJump: !open && fromJump, cue,
    stand, jumpOpen,
  });
  const c: ClockFrame = { open, why, key, grid, sec: pos, stepTo: pos, rate, brk, visual: h?.v ?? null, audible: !!ck?.audible };
  fr.decks.set(name, c);
  return c;
}

// ---------- latches ----------

interface OpenWindow { index: number; at: number; closeP: number; value: number; wire: GateWire; sends: boolean; carries: GateCarries }
/** what a trigger counts on: the song's sections, or an event list — `key` changes when they do */
interface Ctx { key: string; sections: readonly Section[] | null; list: EventList | null }
const NO_CTX: Ctx = { key: '', sections: null, list: null };
interface Latch {
  readonly id: string;
  src: string;
  sig: string;
  /** fired is counted from a known place */
  armed: boolean;
  /** the highest index fired since the last real break */
  fired: number;
  /** where the last opening fired opens (song or track seconds) and when it fired (performance.now()): P1's stand-in */
  lastAt: number;
  lastMs: number;
  /** the clock and its key (a deck's player and track, the song and its grid) lastAt is on: another forgets it */
  lastOn: string;
  srcKey: string;
  open: OpenWindow | null;
  why: GateClosedWhy;
  /** the clock it ran on last: 'song' or 'deck:<sel>' */
  clock: string;
  /** a live pulse (X7): ready to open again (it fell below RISE_REARM), and its openings counted */
  riseArmed: boolean;
  rises: number;
  /** the frame it last saw (engine frames) */
  seen: number;
  cg: CompiledGate | null;
  ctx: Ctx;
  frame: ClockFrame | null;
}
const latches = new Map<string, Latch>();

const newLatch = (id: string, src: string, sig: string): Latch => ({
  id, src, sig, armed: false, fired: -Infinity, lastAt: -Infinity, lastMs: -Infinity, lastOn: '', srcKey: '', open: null, why: 'between', clock: 'song', riseArmed: false, rises: 0, seen: 0, cg: null, ctx: NO_CTX, frame: null,
});

/** an opening: its index, when it opens, the grid position it closes at, and the level it carries */
export interface Opening { index: number; at: number; closeP: number; level: number }

/** this frame's state: who is asked, what a frame shares, and where edges go */
interface FrameCtx {
  read: GateReader;
  nowMs: number;
  sec: number;
  jumps: readonly PlayheadJump[];
  overflow: boolean;
  stalled: boolean;
  blackout: boolean;
  late: number;
  skipped: number;
  wires: Map<string, GateWire | null>;
  song: ClockFrame | null;
  decks: Map<string, ClockFrame>;
  sections: { list: readonly Section[]; key: string } | null;
  lists: Map<string, Ctx>;
}
let F: FrameCtx | null = null;
/** where edges go now: the frame's list, closeGates', the stop hook's */
let out: GateEdge[] | null = null;
let frameNo = 0;
let lastNowMs: number | null = null;
let sink: GateSink | null = null;
const counts = { fired: 0, late: 0, skipped: 0 };

const STATE_WHYS = new Set<GateEdgeWhy>(['stopped', 'scrubbing', 'switching', 'no-song', 'no-grid', 'deck-stopped', 'deck-no-grid', 'blackout', 'override', 'no-trigger', 'missing']);
const closedWhyOf = (why: GateEdgeWhy): GateClosedWhy => (STATE_WHYS.has(why) ? why as GateClosedWhy : 'between');

function emit(L: Latch, edge: 'open' | 'close', value: number, wire: GateWire, why: GateEdgeWhy): void {
  out?.push({ routeId: L.id, src: L.src, edge, value, wire, why });
}

function writeView(L: Latch): void {
  const open = !!L.open, value = L.open ? L.open.value : null, why = L.open ? null : L.why;
  const v = gateViews.get(L.id);
  if (v && v.open === open && v.value === value && v.why === why) return;
  gateViews.set(L.id, { open, value, why });
}

/**
 * Close a latch: its view reads closed at once (X2), then its 0 / note-off goes to the wire it opened on — none for an
 * opening that sent nothing (N6), none when silent (PANIC), only a note with notesOnly (an OVERRIDE's set), and none on a
 * STREAM or DMX route closed by an edit or by leaving: the stream carries what it carries now (X23).
 */
function close(L: Latch, why: GateEdgeWhy, opts?: { silent?: boolean; notesOnly?: boolean }): void {
  const o = L.open;
  L.open = null;
  L.why = closedWhyOf(why);
  writeView(L);
  if (!o || !o.sends || opts?.silent) return;
  if (opts?.notesOnly && o.wire.kind !== 'note') return;
  if ((why === 'changed' || why === 'left') && (o.carries === 'stream' || o.carries === 'level')) return;
  emit(L, 'close', 0, o.wire, why);
}

/** between openings, a closed latch says what keeps it so: BLACKOUT, an OVERRIDE, a missing MIDI output, or nothing */
function settleWhy(L: Latch, r: GateRouteInput): void {
  if (L.open) return;
  L.why = F!.blackout ? 'blackout' : r.overridden ? 'override' : L.why === 'no-output' || L.why === 'bad-address' ? L.why : 'between';
}

function wireFor(r: GateRouteInput): GateWire | null {
  const fr = F!;
  if (fr.wires.has(r.m.id)) return fr.wires.get(r.m.id)!;
  const w = fr.read.wire(r.m);
  fr.wires.set(r.m.id, w);
  return w;
}

// ---------- triggers: the newest opening at a time, and an opening by its index ----------

const barAt = (g: BeatGrid, sec: number): number => { const j = lineAt(g, sec); return j < 0 ? 0 : g.bar[j]; };
/** a bar REPEAT's step `i`: its first bar's first line + STARTING ON, in grid position (null: that bar has no line) */
function repeatBarP(g: BeatGrid, every: number, offsetBeats: number, i: number): number | null {
  const li = g.barLine.get(1 + i * every);
  return li === undefined ? null : g.num[li] + offsetBeats;
}

/** the index of the newest opening at or before `sec` (§2.7.5's table), null = none yet */
function newestIndex(g: BeatGrid, t: GateTrigger, ctx: Ctx, sec: number): number | null {
  switch (t.kind) {
    case 'beat': { const j = lineAt(g, sec); return j < 0 ? null : g.num[j]; }
    case 'bar': { const B = barAt(g, sec); return B < 1 ? null : B; }
    case 'phrase': { const B = barAt(g, sec); return B < 1 ? null : Math.floor((B - 1) / 8) + 1; }
    case 'section': {
      // sectionAt's rule (sections.ts): the section sec is in, -1 in a gap — never section 0 for it (G15)
      const s = ctx.sections ?? [];
      const i = s.findIndex((x) => sec >= x.start && sec < x.end);
      return i < 0 ? null : i + 1;
    }
    case 'repeat': {
      if (t.unit === 'beat') return Math.floor((gridPos(g, sec) - 1 - t.offsetBeats) / t.every + 1e-9);
      const B = barAt(g, sec);
      if (B < 1) return null;
      let i = Math.floor((B - 1) / t.every);
      const atP = repeatBarP(g, t.every, t.offsetBeats, i);
      if (atP === null || gridPos(g, sec) < atP - 1e-9) i -= 1;
      return i < 0 ? null : i;
    }
    case 'events': { const i = ctx.list ? eventIndexAt(ctx.list, sec) : 0; return i > 0 ? i : null; }
    case 'rise': return null;
  }
}

/** the opening of index `i`: when it opens, where it closes (grid position) and the level it carries */
function openingAt(g: BeatGrid, t: GateTrigger, ctx: Ctx, i: number, len: number | 'drawn'): Opening | null {
  const span = len === 'drawn' ? 1 : len;
  let at: number, P0: number;
  switch (t.kind) {
    case 'beat': { const j = lineOfNum(g, i); if (j < 0) return null; at = g.sec[j]; P0 = g.num[j]; break; }
    case 'bar': { const j = g.barLine.get(i); if (j === undefined) return null; at = g.sec[j]; P0 = g.num[j]; break; }
    case 'phrase': { const j = firstLineFromBar(g, 1 + 8 * (i - 1)); if (j < 0 || g.bar[j] > 8 * i) return null; at = g.sec[j]; P0 = g.num[j]; break; }
    case 'section': { const s = ctx.sections?.[i - 1]; if (!s) return null; at = s.start; P0 = gridPos(g, at); break; }
    case 'repeat': {
      const p = t.unit === 'beat' ? 1 + t.offsetBeats + i * t.every : repeatBarP(g, t.every, t.offsetBeats, i);
      if (p === null) return null;
      P0 = p; at = gridSec(g, p);
      break;
    }
    case 'events': {
      const list = ctx.list;
      if (!list || i < 1 || i > list.at.length) return null;
      at = list.at[i - 1];
      P0 = gridPos(g, at);
      const closeP = len === 'drawn' && list.end ? gridPos(g, list.end[i - 1]) : P0 + span;
      return { index: i, at, closeP, level: list.level(i - 1) };
    }
    default: return null;
  }
  return { index: i, at, closeP: P0 + span, level: 1 };
}

/** The newest opening of a trigger at or before `sec` on a grid, by §2.7.5's table — pure (the trigger tests read it). */
export function triggerAt(g: BeatGrid, t: GateTrigger, sec: number, len: number | 'drawn', on?: { sections?: readonly Section[]; list?: EventList }): Opening | null {
  const ctx: Ctx = { key: '', sections: on?.sections ?? null, list: on?.list ?? null };
  const i = newestIndex(g, t, ctx, sec);
  return i === null ? null : openingAt(g, t, ctx, i, len);
}

/** where an index count starts when nothing has opened yet (gateReport's next opening) */
function firstIndex(g: BeatGrid, t: GateTrigger): number {
  return t.kind === 'beat' ? g.num[0] : t.kind === 'repeat' ? 0 : 1;
}

// ---------- the frame ----------

/** the song's sections (D3: sectionAt's), with a key of their count and starts — edited in place, read every frame */
function sectionsCtx(): Ctx {
  const fr = F!;
  const list = E.A?.sections ?? [];
  if (!fr.sections || fr.sections.list !== list) {
    let key = `s${list.length}`;
    for (const s of list) key += `|${s.start}`;
    fr.sections = { list, key };
  }
  return { key: fr.sections.key, sections: list, list: null };
}

/** the song's sung words, flat (lyrics.ts allWords' own cache rule: per Lyrics object) */
const wordsOf = new WeakMap<Lyrics, LyricWord[]>();
function songWords(): LyricWord[] | null {
  const ly = E.songId ? allSongData().get(E.songId)?.lyrics : undefined;
  if (!ly || !Array.isArray(ly.lines)) return null;
  let w = wordsOf.get(ly);
  if (!w) { w = ly.lines.flatMap((l) => l.words ?? []); wordsOf.set(ly, w); }
  return w;
}

/** a trigger's sections or event list — each list read once a frame however many routes share it (a lane's laneSig) */
function ctxFor(t: GateTrigger, c: ClockFrame): Ctx {
  if (t.kind === 'section') return sectionsCtx();
  if (t.kind !== 'events') return NO_CTX;
  const fr = F!;
  const name = t.list === 'deckHits' ? `hits|${c.key}` : t.list === 'deckEss' ? `deckess-${t.what}|${c.key}` : t.list === 'notes' ? `notes|${t.lane ?? 0}` : t.list;
  let ctx = fr.lists.get(name);
  if (!ctx) {
    const A = E.A;
    let list: EventList = NO_EVENTS;
    if (t.list === 'kick') list = A ? kickEvents(A) : NO_EVENTS;
    else if (t.list === 'words') { const w = songWords(); list = w ? wordEvents(w) : NO_EVENTS; }
    else if (t.list === 'deckHits') list = c.visual ? deckHitEvents(c.visual) : NO_EVENTS;
    else if (t.list === 'deckEss') list = deckEssEvents(t.sel, t.what, c.visual);
    else list = A ? laneEvents(A, E.notes, t.lane ?? 0) : NO_EVENTS;
    ctx = { key: list.key, sections: null, list };
    fr.lists.set(name, ctx);
  }
  return ctx;
}

/**
 * an opening's value: 1 (ON·), the event's level — 0 on a deck its clock does not hear (stopped, off air) — or the source
 * at the opening: on a deck's grid read as its clock has the deck, so a CDJ-3000's PLAY its status has not told yet opens
 * with the deck's value, not the 0 of a deck its status still says is PAUSED (N6 would send nothing for it)
 */
function valueOf(L: Latch, r: GateRouteInput, o: Opening): number {
  const cg = r.cg, c = L.frame!;
  const deck: DeckClockReading | undefined = cg.clock.kind === 'deck' ? { sel: cg.clock.sel, v: c.visual, pos: c.sec, audible: c.audible } : undefined;
  return F!.read.shape(r.m, cg.carry === 'one' ? 1 : cg.carry === 'event' ? (c.audible ? o.level : 0) : F!.read.input(r.m, o.at, deck));
}
/** N6: an EDGES or NOTE opening of 0 sends nothing — no 1-velocity note, no lone 0 — and owes no close */
const sendsValue = (cg: CompiledGate, value: number): boolean => !((cg.carries === 'edges' || cg.carries === 'notes') && !(value > 0));

// ---------- the handover's fire floor (BACKUP [0.43.0]) ----------

/** an opening this little past the floor still counts as the old LIVE computer's */
export const FIRE_FLOOR_TOL_SEC = 0.002;
/** the floor goes a second past its second */
export const FIRE_FLOOR_HOLD_SEC = 1;
let fireFloor: { songId: string; sec: number } | null = null;

/**
 * A handover's `gates` step (backupTakeover): the song second the old LIVE computer's engine had reached when it handed
 * over. On that song's clock an opening at or before it (+ FIRE_FLOOR_TOL_SEC) was sent by that computer: here it is
 * counted and its window kept — so it closes on time on this computer's wire — but nothing of it is sent. The floor goes
 * on a song change, a break of the song's clock (a seek, a loop wrap, a stop), or a second past it. null clears it.
 */
export function setGateFireFloor(f: { songId: string; sec: number } | null): void {
  fireFloor = f && f.songId && Number.isFinite(f.sec) ? { songId: f.songId, sec: f.sec } : null;
}

/** The floor as it stands (tests, the LOG). */
export function gateFireFloor(): { songId: string; sec: number } | null {
  return fireFloor ? { ...fireFloor } : null;
}

/** the song clock's frame keeps the floor only while it runs on, unbroken, on the floor's song and within its second */
function settleFireFloor(open: boolean, brk: Break, id: string | null, sec: number): void {
  if (!fireFloor) return;
  if (!open || brk.kind !== 'none' || id !== fireFloor.songId || sec > fireFloor.sec + FIRE_FLOOR_HOLD_SEC) fireFloor = null;
}

/** an opening on the song's clock the old LIVE computer already sent */
const underFloor = (L: Latch, o: Opening): boolean => !!fireFloor && L.clock === 'song' && E.songId === fireFloor.songId && o.at <= fireFloor.sec + FIRE_FLOOR_TOL_SEC;

/**
 * One opening fires: a window still open closes first (a note-off before the next note-on, D6/D7). Under BLACKOUT or an
 * OVERRIDE the index counts and nothing opens.
 * A window that fell wholly between two frames goes out as an opening and its close in one batch (a level cannot show
 * it), unless the frame came after a stall: then it never opens. An opening a loop wrap cuts below MIN_WINDOW_SEC is not
 * sent at all (X29). A stall counts an opening late or skipped (machine health) only when it sends: N6's 0 never leaves.
 */
function fire(L: Latch, r: GateRouteInput, o: Opening, P: number, cutAt?: number): void {
  const fr = F!;
  L.fired = o.index;
  L.lastAt = o.at;
  L.lastMs = fr.nowMs;
  if (underFloor(L, o)) { floored(L, r, o, P); return; }
  if (L.open) close(L, 'retrigger');
  if (fr.blackout) { L.why = 'blackout'; return; }
  if (r.overridden) { L.why = 'override'; return; }
  if (cutAt !== undefined && cutAt - o.at < MIN_WINDOW_SEC) return;
  const m = r.m, cg = r.cg;
  const value = valueOf(L, r, o);
  const wire = wireFor(r);
  if (!wire) { L.why = fr.read.noWire?.(m) ?? (cg.carries === 'notes' ? 'no-output' : 'between'); return; }
  const sends = sendsValue(cg, value);
  if (P >= o.closeP - 1e-9) {
    if (fr.stalled) { if (sends) fr.skipped += 1; return; }
    if (sends && cg.carries !== 'level') { emit(L, 'open', value, wire, 'fire'); emit(L, 'close', 0, wire, 'natural'); counts.fired++; }
    return;
  }
  L.open = { index: o.index, at: o.at, closeP: o.closeP, value, wire, sends, carries: cg.carries };
  if (sends) emit(L, 'open', value, wire, 'fire');
  counts.fired++;
  if (fr.stalled && sends) fr.late += 1;
}

/**
 * An opening under the handover's fire floor: the old LIVE computer sent it (and the close of the window before it).
 * The window before it closes silently, and this one stands as fire() would leave it — its close goes out on time, on
 * this computer's wire — but nothing opens on the wire now.
 */
function floored(L: Latch, r: GateRouteInput, o: Opening, P: number): void {
  const fr = F!;
  if (L.open) close(L, 'retrigger', { silent: true });
  if (fr.blackout) { L.why = 'blackout'; return; }
  if (r.overridden) { L.why = 'override'; return; }
  if (P >= o.closeP - 1e-9) return;
  const wire = wireFor(r);
  if (!wire) { L.why = fr.read.noWire?.(r.m) ?? (r.cg.carries === 'notes' ? 'no-output' : 'between'); return; }
  const value = valueOf(L, r, o);
  L.open = { index: o.index, at: o.at, closeP: o.closeP, value, wire, sends: sendsValue(r.cg, value), carries: r.cg.carries };
}

/**
 * Step a latch on to `toSec`: its window closes where it ends; the openings crossed since the last one fired fire, oldest
 * first — at most MAX_FIRES_PER_FRAME (the oldest, then the newest; the rest are skipped, X25). After a stall only the
 * newest fires, the ones it jumped skipped. A skipped opening counts (machine health) only when fire() would have sent it.
 */
function step(L: Latch, r: GateRouteInput, c: ClockFrame, t: GateTrigger, ctx: Ctx, toSec: number, cutAt?: number): void {
  const fr = F!, g = c.grid!;
  const P = gridPosMemo(g, toSec);
  if (L.open && P >= L.open.closeP - 1e-9) close(L, 'natural');
  const newest = newestIndex(g, t, ctx, toSec);
  if (newest === null || newest <= L.fired) return;
  const len = r.cg.lenBeats;
  const one = (i: number) => { const o = openingAt(g, t, ctx, i, len); if (o) fire(L, r, o, P, cutAt); else L.fired = i; };
  const skip = (from: number, to: number) => {
    if (fr.blackout || r.overridden || !wireFor(r)) return;
    for (let i = from; i < to; i++) { const o = openingAt(g, t, ctx, i, len); if (o && sendsValue(r.cg, valueOf(L, r, o))) fr.skipped += 1; }
  };
  if (!Number.isFinite(L.fired) || fr.stalled) {
    if (Number.isFinite(L.fired)) skip(L.fired + 1, newest);
    one(newest);
    return;
  }
  const crossed = newest - L.fired, first = L.fired + 1;
  if (crossed <= MAX_FIRES_PER_FRAME) { for (let i = first; i <= newest; i++) one(i); return; }
  for (let i = first; i < first + MAX_FIRES_PER_FRAME - 1; i++) one(i);
  skip(first + MAX_FIRES_PER_FRAME - 1, newest);
  one(newest);
}

/**
 * A live pulse (X7): it opens on the frame its sampled value crosses RISE_OPEN upward, carrying that value, and opens
 * again only after it fell below RISE_REARM. A seek, a wrap or a new song or track waits for it to fall first.
 */
function rise(L: Latch, r: GateRouteInput, c: ClockFrame): void {
  const fr = F!, b = c.brk, g = c.grid!;
  if (!L.armed) { L.armed = true; L.riseArmed = false; }
  else if (b.kind === 'land' || b.kind === 'loop' || b.kind === 'rearm') { close(L, b.kind === 'land' ? 'seek' : b.kind); L.riseArmed = false; }
  const P = gridPosMemo(g, c.stepTo);
  if (L.open && P >= L.open.closeP - 1e-9) close(L, 'natural');
  const x = fr.read.input(r.m, c.sec);
  if (!L.riseArmed) { if (x < RISE_REARM) L.riseArmed = true; return; }
  if (!(x >= RISE_OPEN)) return;
  L.riseArmed = false;
  const len = r.cg.lenBeats === 'drawn' ? 1 : r.cg.lenBeats;
  fire(L, r, { index: ++L.rises, at: c.sec, closeP: gridPos(g, c.sec) + len, level: x }, P);
}

function advanceRoute(r: GateRouteInput): void {
  const fr = F!, id = r.m.id;
  let L = latches.get(id);
  if (!L) { L = newLatch(id, r.m.src, r.sig); latches.set(id, L); }
  else if (L.sig !== r.sig) {
    // an edit (address, kind, target, source, scope, INT, the GATE): its open window closes where it opened
    close(L, 'changed');
    const fresh = newLatch(id, r.m.src, r.sig);
    Object.assign(L, fresh);
  }
  L.seen = frameNo;
  L.src = r.m.src;
  L.cg = r.cg;
  const ck = r.cg.clock;
  const c = ck.kind === 'deck' ? deckClock(ck.sel) : songClock();
  L.clock = ck.kind === 'deck' ? `deck:${ck.sel}` : 'song';
  L.frame = c;
  // P1's stand-in never reads an opening another deck, track, song or grid fired (a re-arm, a key change while closed)
  const on = `${L.clock}|${c.key}`;
  if (L.lastOn !== on) { L.lastOn = on; L.lastAt = -Infinity; L.lastMs = -Infinity; }
  if (!c.open) { close(L, c.why!); L.riseArmed = false; writeView(L); return; }
  if (r.missing) { close(L, 'missing'); L.armed = false; writeView(L); return; }
  const t = r.cg.trigger;
  if (!t) { close(L, 'no-trigger'); L.armed = false; writeView(L); return; }
  if (L.open && fr.blackout) close(L, 'blackout');
  if (L.open && r.overridden) close(L, 'override', { notesOnly: true });
  if (t.kind === 'rise') { L.ctx = NO_CTX; rise(L, r, c); settleWhy(L, r); writeView(L); return; }
  const ctx = ctxFor(t, c);
  L.ctx = ctx;
  const g = c.grid!;
  const idx = (s: number) => newestIndex(g, t, ctx, s) ?? -Infinity;
  const b = c.brk;
  if (!L.armed) {
    L.fired = idx(b.kind === 'land' ? b.at - (b.tol ?? LAND_TOL_SEC) : b.kind === 'resume' || b.kind === 'loop' ? b.at - LAND_TOL_SEC : c.sec);
    L.armed = true;
    L.srcKey = ctx.key;
  } else {
    switch (b.kind) {
      case 'resume': L.fired = Math.max(L.fired, idx(b.at - LAND_TOL_SEC)); break;
      case 'land': {
        close(L, 'seek');
        // P1: an opening fired around the jump where the deck never played stands in for the one it landed on
        const s = b.standIn, tol = b.tol ?? LAND_TOL_SEC;
        const stands = !!s && L.lastMs >= s.sinceMs && L.lastAt >= s.fromSec - s.slack;
        L.fired = idx(stands ? b.at : b.at - tol);
        break;
      }
      case 'anchor': L.fired = Math.max(L.fired, idx(c.sec)); break;
      case 'loop': {
        // the pass that ended: what it crossed up to LAND_TOL_SEC before its end fires; its open window is cut there
        const cut = Math.min(b.from, b.loopB);
        step(L, r, c, t, ctx, cut - LAND_TOL_SEC, cut);
        close(L, 'loop');
        L.fired = idx(b.at - LAND_TOL_SEC);
        break;
      }
      case 'rearm': close(L, 'rearm'); L.fired = idx(c.sec); break;
      case 'none': break;
    }
    // sections edited, the lyrics or the lane's notes changed: where the playhead stands counts as fired (no spurious edge)
    if (L.srcKey !== ctx.key) { L.fired = idx(c.sec); L.srcKey = ctx.key; }
  }
  step(L, r, c, t, ctx, c.stepTo);
  settleWhy(L, r);
  writeView(L);
}

/** The stop hook (the journal's microtask in the pause's own task): every song-clock gate closes once, now. */
function onStop(): void {
  const edges: GateEdge[] = [];
  const prev = out;
  out = edges;
  try {
    for (const L of latches.values()) if (L.clock === 'song') { close(L, 'stopped'); L.riseArmed = false; }
  } finally { out = prev; }
  if (songMemo) songMemo = { ...songMemo, open: false };
  if (edges.length && sink) sink(edges);
}

/**
 * Start the engine's listeners (gateRuntime.startGateEngine): the playhead journal and its stop hook, whose closing
 * edges go to `sink`. Returns the stop.
 */
export function startGateEdges(s: GateSink): () => void {
  sink = s;
  const off = startPlayheadJournal(onStop);
  return () => { off(); if (sink === s) sink = null; };
}

/**
 * One frame: the journal's jumps first, then every gated route on its clock, in order; a latch whose route is gone,
 * off, out of scope or ungated now closes and is forgotten. An idle frame (no gated route, no latch) reads no clock and
 * forgets every clock's last frame. Late and skipped openings go to machine health, never a LOG line per edge.
 */
export function advanceGates(routes: readonly GateRouteInput[], read: GateReader, nowMs: number, sec: number): GateEdge[] {
  const { jumps, overflow } = takeJumps();
  if (fireFloor && (!routes.length || E.songId !== fireFloor.songId || sec > fireFloor.sec + FIRE_FLOOR_HOLD_SEC)) fireFloor = null;
  if (!routes.length && !latches.size) { songMemo = null; deckMemos.clear(); lastNowMs = nowMs; return []; }
  const gapMs = lastNowMs === null ? 0 : nowMs - lastNowMs;
  lastNowMs = nowMs;
  frameNo++;
  const edges: GateEdge[] = [];
  const fr: FrameCtx = {
    read, nowMs, sec, jumps, overflow, stalled: gapMs >= STALL_GAP_MS, blackout: isBlackout(), late: 0, skipped: 0,
    wires: new Map(), song: null, decks: new Map(), sections: null, lists: new Map(),
  };
  const prevF = F, prevOut = out;
  F = fr;
  out = edges;
  try {
    for (const r of routes) advanceRoute(r);
    for (const [id, L] of latches) if (L.seen !== frameNo) { close(L, 'left'); latches.delete(id); gateViews.delete(id); }
  } finally { F = prevF; out = prevOut; }
  if (!fr.song) songMemo = null;
  for (const k of [...deckMemos.keys()]) if (!fr.decks.has(k)) deckMemos.delete(k);
  counts.late += fr.late;
  counts.skipped += fr.skipped;
  if (fr.late + fr.skipped > 0) noteGateEdges(fr.late, fr.skipped, gapMs, nowMs);
  return edges;
}

/**
 * Close the latches `filter` names now (BLACKOUT, PANIC, an OVERRIDE set, a project open, a page unload): each keeps the
 * index it fired, so nothing opens before its next edge. `silent` sends nothing; `notesOnly` only the notes' offs.
 */
export function closeGates(filter: (routeId: string) => boolean, why: GateEdgeWhy, opts?: { silent?: boolean; notesOnly?: boolean }): GateEdge[] {
  const edges: GateEdge[] = [];
  const prev = out;
  out = edges;
  try {
    for (const L of latches.values()) if (filter(L.id)) close(L, why, opts);
  } finally { out = prev; }
  return edges;
}

export interface GateReport { open: boolean; why: GateClosedWhy | null; clock: string; nextOpenInSec: number | null }
/** A gated route's gate as the engine left it: open or why not, its clock, and how long to its next opening while that runs. */
export function gateReport(routeId: string): GateReport | null {
  const L = latches.get(routeId);
  if (!L || !L.cg) return null;
  const ck = L.cg.clock;
  const clock = ck.kind === 'deck' ? `${gateDeckName(ck.sel)}'s grid` : 'the song\'s grid';
  const c = L.frame, t = L.cg.trigger;
  let next: number | null = null;
  if (c && c.open && c.grid && t && t.kind !== 'rise') {
    const n = newestIndex(c.grid, t, L.ctx, c.sec);
    let i = n !== null ? n + 1 : firstIndex(c.grid, t);
    for (let k = 0; k < 64; k++, i++) {
      const o = openingAt(c.grid, t, L.ctx, i, 1);
      if (!o) { if (t.kind === 'events' || t.kind === 'section') break; continue; }
      if (o.at > c.sec + 1e-9) { next = (o.at - c.sec) / (c.rate > 0 ? c.rate : 1); break; }
    }
  }
  return { open: !!L.open, why: L.open ? null : L.why, clock, nextOpenInSec: next };
}

export function gateEngineCounts(): { fired: number; late: number; skipped: number } {
  return { ...counts };
}

export function resetGateEngineForTest(): void {
  for (const id of latches.keys()) gateViews.delete(id);
  latches.clear();
  songMemo = null;
  deckMemos.clear();
  lastNowMs = null;
  sink = null;
  counts.fired = counts.late = counts.skipped = 0;
  if (noGridSong) clearLogOnce(`gate-no-grid:${noGridSong}`);
  noGridSong = null;
  fireFloor = null;
  resetPlayheadJournalForTest();
}
