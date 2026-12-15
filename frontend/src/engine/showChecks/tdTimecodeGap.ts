/**
 * [0.63.1] Does StruKture send the timecode the Strukture Timeline in TouchDesigner reads? Pure, so SHOW CHECK's
 * td-no-timecode and the TOUCHDESIGNER BRIDGE's title bar (through engine/tdTimecodeFeed.ts) decide alike.
 */
import { hostProblem } from '../oscHost';
import type { TdClockState, TdStatus } from '../tdProtocol';

/** What StruKture sends: Art-Net timecode, and any timecode at all (Art-Net, MTC or LTC). */
export interface TdTcSent { artnet: boolean; any: boolean }
/** Which timecode the component waits for and StruKture does not send. */
export type TdTimecodeGap = 'artnet' | 'timecode';
/** The kinds of timecode another device was seen feeding the component (see noteTdClock). */
export type TdClockElsewhere = Partial<Record<TdTimecodeGap, boolean>>;
type TdClock = { source: TdStatus['clock']['source']; state: TdClockState };

type TcSettings = { anTcOut?: boolean; anHost?: string; tcOutOn?: boolean; mtcOut?: string };

/**
 * What Settings › TIMECODE sends, with `gen` = a Generator engine is switched on (Art-Net timecode and MTC go out
 * only from one; LTC out plays without — generated, or the song file's own timecode side).
 */
export function tdTcSent(S: TcSettings, gen: boolean): TdTcSent {
  const artnet = gen && !!S.anTcOut && hostProblem(S.anHost ?? '') === '';
  const mtc = gen && !!S.mtcOut && S.mtcOut !== 'None';
  return { artnet, any: artnet || mtc || !!S.tcOutOn };
}

const kindOf = (source: TdClock['source']): TdTimecodeGap | null => (source === 'artnet' ? 'artnet' : source === 'timecode' ? 'timecode' : null);

/**
 * The timecode the component waits for (not LOCKED) and StruKture does not send: 'artnet' for an ART-NET clock while
 * no Art-Net timecode goes out (LTC or MTC does not reach it); 'timecode' for an LTC / MTC clock while no timecode goes
 * out at all (which one reaches its Timecode OP StruKture cannot tell). Null otherwise: LOCKED, its own clock, a CHOP
 * of seconds, no clock read — and while another device is the show's clock: StruKture chases one (`chasing`), or one
 * was seen feeding the component this session (`elsewhere`), so a stopped show clock is not StruKture's to send.
 */
export function tdTimecodeGap(clock: TdClock | null | undefined, sent: TdTcSent, opts: { elsewhere?: TdClockElsewhere; chasing?: boolean } = {}): TdTimecodeGap | null {
  if (!clock || clock.state === 'LOCKED' || clock.state === 'INTERNAL' || opts.chasing) return null;
  const kind = kindOf(clock.source);
  if (!kind || opts.elsewhere?.[kind]) return null;
  if (kind === 'artnet') return sent.artnet ? null : 'artnet';
  return sent.any ? null : 'timecode';
}

/** How long StruKture must have sent none of a kind before a LOCKED reading of it is someone else's: the component
 *  leaves LOCKED within a second of its timecode stopping, and a status reading can be a moment old. */
export const TD_ELSEWHERE_SETTLE_MS = 4000;

/** What noteTdClock remembers between readings: since when StruKture has sent none of each kind (null: it sends). */
export interface TdClockMemory { notSentSince: Record<TdTimecodeGap, number | null>; elsewhere: TdClockElsewhere }
export const newTdClockMemory = (): TdClockMemory => ({ notSentSince: { artnet: null, timecode: null }, elsewhere: {} });

/**
 * One reading of the component's clock with what StruKture sends at that moment: a LOCKED clock of a kind StruKture
 * has not sent for TD_ELSEWHERE_SETTLE_MS is fed by another device, remembered for the session. True when the memory
 * changed. (A project switched to one whose TIMECODE OUT is off leaves the component LOCKED for a moment on what the
 * last one sent: the settle time keeps that from counting.)
 */
export function noteTdClock(mem: TdClockMemory, clock: TdClock | null | undefined, sent: TdTcSent, now: number): boolean {
  const was = { ...mem.elsewhere };
  mem.notSentSince.artnet = sent.artnet ? null : mem.notSentSince.artnet ?? now;
  mem.notSentSince.timecode = sent.any ? null : mem.notSentSince.timecode ?? now;
  const kind = clock && clock.state === 'LOCKED' ? kindOf(clock.source) : null;
  const since = kind ? mem.notSentSince[kind] : null;
  if (kind && since !== null && now - since >= TD_ELSEWHERE_SETTLE_MS) mem.elsewhere[kind] = true;
  return was.artnet !== mem.elsewhere.artnet || was.timecode !== mem.elsewhere.timecode;
}
