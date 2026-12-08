/**
 * Test-only: a DJ deck on DECK SYNC, packet by packet [0.42.0] — what gateEdgesDeckSim.test.ts runs the deck clock on.
 * The truth: a playhead that plays, pauses and jumps (a CUE, a hot cue, a beat jump, a loop's wrap, a needle search) at
 * given moments.
 *
 * A CDJ-3000 (the default): a position packet every 30 ms with the playhead (whole ms); its play state only in status
 * packets — every 200 ms, and with `statusOnChange` the moment it changes too. StruKture's native side (ProDjLinkService):
 * the last position packet, run on only while the last status said PLAYING (positionAt), a jump wherever a packet leaves
 * the run from the one before — standing, or playing on — by more than JUMP_SEC, whether the packets move on
 * (notePosition) and when the status last changed, told in the snapshot: BEAT GATES' deck clock plays as whichever of the
 * two changed last says (deckClockPlays); DECK·LEVEL reads the status, but for a DECK· route's opening on its deck's grid,
 * which reads it where the deck clock has the deck (`deckRoutes`: two such routes, read as ROUTING reads them).
 *
 * An older player (`player: 'older'`, before the CDJ-3000): no position packets. A beat packet each time it plays on into
 * a new beat (not when it starts or lands on one), its beat number in every status packet; the native side counts beats
 * from them — a beat packet adds one, a status puts its own number unless it is one behind within 300 ms, a paused status
 * restarts the count's clock — and says the start of that beat, run on while PLAYING by at most two beats (positionAt): a
 * paused deck stands at the start of its beat, and after a jump it reads wrong until the next status. A deck DECK SYNC ›
 * MIX hears (`player: 'mix'`): where it plays, and whether, the moment it is asked — no packets, no jumps told.
 *
 * DECK SYNC (deckSync.ts's poll): with FOLLOW on asked again 40 ms after an answer that said the followed deck was PLAYING
 * and 100 ms after one that did not, with it off 150 ms; a poll that fails is asked again 1000 ms later; each answer
 * reaches the page `latencyMs` after it was read. The page runs a frame every 16.7 ms. Every phase and every latency
 * comes from the seed, so a run is the same each time.
 */
import { gateEngineCounts } from '@/engine/gateEdges';
import { useSettings } from '@/settings/settings';
import { DECK_SYNC_DEFAULTS } from '@/settings/deckSyncConfig';
import type { DjDeck } from '@/engine/deckMatch';
import { deckClockPlays, deckSourceVal } from '@/engine/deckWave';
import { gateReader } from '@/engine/gateRuntime';
import type { Mapping } from '@/engine/routing';
import { beats, deckSnapshot, deckVisuals, edgeRig, edgeRoute, engineRoute, every, gateOf, resetDecks } from './gateEdgesKit';

export const FRAME_MS = 1000 / 60;
export const POSITION_MS = 30;
export const STATUS_MS = 200;
/** ProDjLinkService::kJumpSec */
export const JUMP_SEC = 0.06;
/** the track's grid (gateEdgesKit's gridVisual): a beat every 0.5 s from 0 s */
const BEAT = 0.5;

/** every beat of the deck's grid, ¼-beat LENGTH, EDGES */
const GATE = gateOf({ length: beats(0.25), repeat: every(1) });
/** DECK 1·LEVEL on GATE; its source reads the opening's track second / 100, so each opening names its beat */
const ROUTE = edgeRoute('d', { src: 'DECK 1·LEVEL', curve: 'deck:1:level', gate: GATE });
/**
 * with `deckRoutes`, beside ROUTE on GATE, two routes whose DECK· sources are read as ROUTING's GATE reader reads them
 * (gateRuntime's gateReader): DECK 1·LEVEL on OSC and DECK 1·LOW on a MIDI NOTE — 0.5 wherever the deck is heard, 0 where
 * it is not, and an opening of 0 sends nothing (N6)
 */
export const DECK_ROUTES: readonly Mapping[] = [
  edgeRoute('lvl', { src: 'DECK 1·LEVEL', curve: 'deck:1:level', gate: GATE }),
  edgeRoute('low', { src: 'DECK 1·LOW', curve: 'deck:1:low', kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 1', gate: GATE }),
];

/**
 * [0.45.0] the same two routes on a deck's ESSENTIA sources: DECK 1·RMS on GATE (a level, read as the deck clock has the
 * deck), or DECK 1·BEAT PULSE on a GATE of its own (its beats are events: opened on each, no REPEAT)
 */
export function deckEssRoutes(what: 'rms' | 'beat'): readonly Mapping[] {
  const g = what === 'beat' ? gateOf({ length: beats(0.25), repeat: null }) : GATE;
  const name = what === 'beat' ? 'DECK 1·BEAT PULSE' : 'DECK 1·RMS';
  return [
    edgeRoute('lvl', { src: name, curve: `deckess:1:${what}`, gate: g }),
    edgeRoute('low', { src: name, curve: `deckess:1:${what}`, kind: 'MIDI', addr: 'MIDI NOTE 36 · ch 1', gate: g }),
  ];
}

/** a deterministic PRNG (mulberry32): numbers in [0, 1) */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** what the DJ does `t` ms into the run: the playhead to `to` (a CUE, a hot cue, a beat jump, a loop's wrap, a needle search), and PLAY or PAUSE */
export interface DeckAct { t: number; to?: number; play?: boolean }
/** a run: the deck at `start` s, playing or not, the DJ's acts, and how long it lasts */
export interface DeckRun { start: number; playing: boolean; acts: DeckAct[]; endMs: number }
export interface DeckSimOpts {
  /** a status packet the moment the play state changes as well as every STATUS_MS */
  statusOnChange: boolean;
  follow: boolean;
  /** DECK VIEWER's AHEAD */
  aheadMs?: number;
  /** DECK VIEWER's AHEAD set to `ms` this far into the run */
  aheadAt?: { t: number; ms: number };
  /** an answer's way from the native side to the page, ms (uniform between the two) */
  latencyMs?: readonly [number, number];
  /** the polls asked between these two times (ms into the run) fail */
  failPolls?: readonly [number, number];
  /** a CDJ-3000 (position packets, its jumps told), an older player (beat packets and status only) or a deck MIX hears */
  player?: 'cdj3000' | 'older' | 'mix';
  /** DECK_ROUTES run beside ROUTE (DeckSimResult.sent) — or these two, ids 'lvl' and 'low' (deckEssRoutes) */
  deckRoutes?: boolean | readonly Mapping[];
  seed: number;
}

/**
 * a run's outcome: the beats (track seconds) the route opened for, in the order they left, and when (ms into the run); what
 * DECK SYNC said when (`plays`: as the deck clock reads it, deckClockPlays — a CDJ-3000's status and packets, whichever
 * changed last; another deck's status); openings machine health counted late or skipped; the frames, from DECK SYNC's
 * first answer on, on which DECK 1·LEVEL (0.5 wherever the deck plays) read 0 while the deck played; with `deckRoutes`,
 * every opening DECK_ROUTES sent, with the value it carried and when (ms into the run: its frame, as firedAt)
 */
export interface DeckSimResult {
  fired: number[];
  firedAt: number[];
  said: { t: number; positionSec: number; playing: boolean; plays: boolean }[];
  late: number;
  skipped: number;
  dropouts: number;
  sent: { id: string; t: number; value: number }[];
}

/** what the native side says of the deck at `t`: DjDeck's playhead fields */
type Report = Pick<DjDeck, 'positionSec' | 'playing' | 'precise' | 'jump' | 'positionAgeMs' | 'moving' | 'motionAgeMs' | 'playChangeAgeMs' | 'mix'>;
interface Native {
  /** a status packet at `t` (the truth's play state and beat) */
  status(t: number): void;
  /** the next packet due on its own (a position packet, a beat packet) and its handling */
  next(): number;
  packet(t: number): void;
  /** the DJ acted at `t` */
  act(t: number): void;
  report(t: number): Report;
}

type Truth = (t: number) => { x: number; playing: boolean };

/**
 * a CDJ-3000 and ProDjLinkService: position packets every 30 ms, their jumps and motion (notePosition: moving on by three
 * quarters of the run — of one packet's at most —, back — a jog, reverse play, packets lost while it does — or standing; a
 * jump's packet keeps the motion before it), when its status last changed, positionAt
 */
function cdj3000(truth: Truth, R: () => number, playing: boolean): Native {
  let nextPkt = R() * POSITION_MS;
  let pktAt = nextPkt - POSITION_MS, pktX = Math.round(truth(pktAt).x * 1000) / 1000, statusPlaying = playing;
  // as if it had played, or stood, a while
  let motion = playing ? 1 : 0, motionAt = pktAt - 1000, statusAt = pktAt - 2000;
  const jump = { seq: 0, fromSec: 0, toSec: 0, atMs: 0 };
  return {
    status: (t) => {
      const p = truth(t).playing;
      if (p !== statusPlaying) { statusPlaying = p; statusAt = t; }
    },
    next: () => nextPkt,
    packet: (t) => {
      const x = Math.round(truth(t).x * 1000) / 1000;
      const gap = (t - pktAt) / 1000, step = x - pktX;
      const back = motion < 0 ? Math.max(0, gap - POSITION_MS / 1000) : 0;
      const jumped = step < -JUMP_SEC - back || step > gap + JUMP_SEC;
      if (jumped) Object.assign(jump, { seq: jump.seq + 1, fromSec: pktX + (motion > 0 ? gap : 0), toSec: x, atMs: t });
      const least = Math.max(0.002, 0.75 * Math.min(gap, POSITION_MS / 1000));
      const m = jumped ? motion : step >= least ? 1 : step <= -least ? -1 : 0;
      if (m !== motion) { motion = m; motionAt = t; }
      pktAt = t; pktX = x;
      nextPkt += POSITION_MS;
    },
    act: () => {},
    report: (t) => ({
      positionSec: pktX + (statusPlaying ? (t - pktAt) / 1000 : 0), playing: statusPlaying, precise: true,
      jump: { seq: jump.seq, fromSec: jump.fromSec, toSec: jump.toSec, ageMs: jump.seq ? t - jump.atMs : null }, positionAgeMs: t - pktAt,
      moving: motion > 0, motionAgeMs: t - motionAt, playChangeAgeMs: t - statusAt,
    }),
  };
}

/** an older player and ProDjLinkService: beat packets and status, positionAt's beat count */
function olderPlayer(truth: Truth, start: number, playing: boolean): Native {
  const beatOf = (x: number) => Math.floor(x / BEAT + 1e-9) + 1;
  const beatStart = (n: number) => (n - 1) * BEAT;
  let anchorBeat = beatOf(start);
  let anchorAt = playing ? -(start - beatStart(anchorBeat)) * 1000 : 0;   // as if its beat packet had come on time
  let statusPlaying = playing;
  /** when it next plays into a beat: the next beat's start after the playhead, while it plays */
  const due = (t: number) => {
    const s = truth(t);
    return s.playing ? t + ((Math.floor(s.x / BEAT + 1e-9) + 1) * BEAT - s.x) * 1000 : Infinity;
  };
  let nextBeat = due(0);
  return {
    status: (t) => {
      const s = truth(t), beat = beatOf(s.x);
      if (beat !== anchorBeat) {
        if (!(beat + 1 === anchorBeat && t - anchorAt < 300)) { anchorBeat = beat; anchorAt = t; }
      } else if (!s.playing) anchorAt = t;
      statusPlaying = s.playing;
    },
    next: () => nextBeat,
    packet: (t) => { anchorBeat += 1; anchorAt = t; nextBeat = due(t); },
    act: (t) => { nextBeat = due(t); },
    report: (t) => ({
      positionSec: beatStart(anchorBeat) + (statusPlaying ? Math.min(Math.max(0, t - anchorAt) / 1000, 2 * BEAT) : 0),
      playing: statusPlaying, precise: false, jump: null, positionAgeMs: null,
    }),
  };
}

/** a deck DECK SYNC › MIX hears: where it plays and whether, at once, but no jumps told */
function mixDeck(truth: Truth): Native {
  return {
    status: () => {}, next: () => Infinity, packet: () => {}, act: () => {},
    report: (t) => {
      const s = truth(t);
      return { positionSec: s.x, playing: s.playing, precise: false, jump: null, positionAgeMs: null, mix: { songId: 'mix-song', score: 1, margin: 1, lead: true } };
    },
  };
}

/** Run the deck. */
export function simulateDeck(run: DeckRun, o: DeckSimOpts): DeckSimResult {
  const R = seeded(o.seed);
  const acts = [...run.acts].sort((a, b) => a.t - b.t);
  const truth: Truth = (t) => {
    let x = run.start, playing = run.playing, from = 0;
    for (const a of acts) {
      if (a.t > t) break;
      if (playing) x += (a.t - from) / 1000;
      from = a.t;
      if (a.to !== undefined) x = a.to;
      if (a.play !== undefined) playing = a.play;
    }
    return { x: playing ? x + (t - from) / 1000 : x, playing };
  };
  const [lo, hi] = o.latencyMs ?? [2, 8];
  const native = o.player === 'older' ? olderPlayer(truth, run.start, run.playing) : o.player === 'mix' ? mixDeck(truth) : cdj3000(truth, R, run.playing);
  const flips = o.statusOnChange ? acts.filter((a) => a.play !== undefined).map((a) => a.t) : [];
  deckVisuals(o.aheadMs ?? 0);
  const rig = edgeRig();
  try {
    const side = o.deckRoutes === true ? DECK_ROUTES : o.deckRoutes || [];
    rig.routes = [engineRoute(ROUTE), ...side.map((m) => engineRoute(m))];
    rig.source = (m, sec, deck) => (m.id === ROUTE.id ? sec / 100 : gateReader.input(m, sec, deck));
    const base = rig.perf.now();
    let nextStatus = R() * STATUS_MS, nextPoll = R() * 100, nextFrame = R() * FRAME_MS, flip = 0, act = 0;
    let aheadDue = o.aheadAt ? o.aheadAt.t : Infinity;
    let answer: { at: number; d: Report } | null = null;
    const out: DeckSimResult = { fired: [], firedAt: [], said: [], late: 0, skipped: 0, dropouts: 0, sent: [] };
    for (let guard = 0; guard < 1e6; guard++) {
      const tAct = act < acts.length ? acts[act].t : Infinity;
      const tFlip = flip < flips.length ? flips[flip] : Infinity;
      const t = Math.min(tAct, tFlip, native.next(), nextStatus, answer ? answer.at : nextPoll, nextFrame, aheadDue);
      if (t > run.endMs) break;
      if (t === tAct) { native.act(t); act++; }
      else if (t === tFlip) { native.status(t); flip++; }
      else if (t === aheadDue) { useSettings.getState().update('deckSync', { ...DECK_SYNC_DEFAULTS, waveAheadMs: o.aheadAt!.ms }); aheadDue = Infinity; }
      else if (t === native.next()) native.packet(t);
      else if (t === nextStatus) { native.status(t); nextStatus += STATUS_MS; }
      else if (answer && t === answer.at) {
        deckSnapshot(base + t, answer.d);
        out.said.push({ t, positionSec: answer.d.positionSec, playing: answer.d.playing, plays: deckClockPlays(answer.d) });
        nextPoll = t + (o.follow ? (answer.d.playing ? 40 : 100) : 150);
        answer = null;
      } else if (!answer && t === nextPoll) {
        if (o.failPolls && t >= o.failPolls[0] && t <= o.failPolls[1]) nextPoll = t + 1000;
        else answer = { at: t + lo + R() * (hi - lo), d: native.report(t) };
      } else {
        for (const e of rig.frame(base + t - rig.perf.now())) {
          if (e.edge !== 'open') continue;
          if (e.routeId === ROUTE.id) { out.fired.push(Math.round(e.value * 1e5) / 1e3); out.firedAt.push(t); }
          else out.sent.push({ id: e.routeId, t, value: e.value });
        }
        if (out.said.length && truth(t).playing && deckSourceVal('deck:1:level', rig.perf.now()) === 0) out.dropouts++;
        nextFrame += FRAME_MS;
      }
    }
    const n = gateEngineCounts();
    out.late = n.late;
    out.skipped = n.skipped;
    return out;
  } finally {
    rig.stop();
    resetDecks();
  }
}
