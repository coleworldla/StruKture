/**
 * Ableton Link — StruKture as a peer in the Link session on the network (Serato DJ Pro, Traktor,
 * Ableton Live, Resolume, TouchDesigner …). The native AbletonLinkService holds the Link instance;
 * this module configures it, reads the session ten times a second and, in LEAD, shares the song.
 *
 * - FOLLOW: StruKture only listens and never changes the session, so enabling it never moves anyone's
 *   tempo. DECK SYNC › MIX takes the DJ's tempo moves from it: Serato and Traktor share the master
 *   deck's tempo over Link, the instant the DJ touches the pitch — long before the sound has
 *   changed enough to measure.
 * - LEAD: the playing song is the session's clock — the BPM / BEAT GRID at the heard playhead × the
 *   playback rate, its bars (beat 0 = a downbeat), and play / stop with START/STOP — for the VJ,
 *   lighting and visual apps on Link. Paused, only the tempo (and the stop) are shared.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { normalizeAbletonLink, type AbletonLinkConfig } from '@/settings/abletonLinkConfig';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { heardPosAt, rate as clockRate, useTransport } from './clock';
import { E } from './state';
import { bpmAt, gridBarBeatAt } from './tempoMap';
import { isStandbyNow } from './backupGate';
import { fillerRunning } from './fillers';
import type { Analysis } from './analysis';

export interface LinkState {
  ok?: boolean;
  /** this build carries Ableton Link */
  built: boolean;
  version?: string;
  enabled: boolean;
  lead: boolean;
  startStopSync: boolean;
  /** other apps in the session */
  peers: number;
  tempo: number;
  /** StruKture's beat on the session timeline, and where in the bar it is (0 … quantum) */
  beat: number;
  phase: number;
  quantum: number;
  playing: boolean;
  micros?: number;
  /** LEAD: the last thing StruKture did to the session */
  lastLead?: string;
  /**
   * 'standby' (BACKUP [0.43.0]): this computer stands by, so the host keeps it a FOLLOWer whatever the project asks — the
   * LIVE computer leads. A normal answer, never a warning: LEAD comes back by itself at a takeover.
   */
  held?: string;
}

interface AbletonLinkStore {
  state: LinkState | null;
  /** performance.now() the state is true at (the middle of the round trip) */
  at: number;
  error: string;
}

export const useAbletonLink = create<AbletonLinkStore>(() => ({ state: null, at: 0, error: '' }));

export function abletonLinkConfig(): AbletonLinkConfig { return normalizeAbletonLink(useSettings.getState().set.abletonLink); }

/** Change the Ableton Link settings (project-scoped) and tell the host at once. */
export function setAbletonLink(patch: Partial<AbletonLinkConfig>, label?: string): void {
  useSettings.getState().update('abletonLink', { ...abletonLinkConfig(), ...patch }, label);
  kick();
}

/** The session at `nowMs`: the beat runs on at the session tempo from when it was read. */
export function linkAt(st: Pick<LinkState, 'beat' | 'tempo' | 'quantum'>, at: number, nowMs: number): { beat: number; phase: number } {
  const beat = st.beat + ((st.tempo / 60) * Math.max(0, nowMs - at)) / 1000;
  const q = st.quantum || 4;
  return { beat, phase: ((beat % q) + q) % q };
}

/** LEAD: what StruKture shares — the tempo at the playhead × the playback rate, and the bar beat the playhead is on. */
export function leadFrame(A: Analysis, pos: number, rate: number, playing: boolean): { tempo: number; beat: number; playing: boolean } {
  return { tempo: bpmAt(A, pos) * rate, beat: gridBarBeatAt(A, pos), playing };
}

/** FOLLOW with another app in the session: its tempo is the DJ software's (or whoever leads it). */
export function linkFollowing(st: LinkState | null = useAbletonLink.getState().state): boolean {
  return !!st && st.enabled && st.built && !st.lead && st.peers > 0 && st.tempo > 0;
}

/** One line for the panel. */
export function linkLine(st: LinkState | null, cfg: AbletonLinkConfig, error = ''): string {
  if (error) return error;
  if (!cfg.on) return isNative() ? 'Disabled.' : 'Disabled — Ableton Link needs the desktop app.';
  if (!st) return isNative() ? 'starting…' : 'Ableton Link needs the desktop app.';
  if (!st.built) return 'This build of StruKture was made without Ableton Link.';
  const peers = st.peers === 0 ? 'no other app in the session yet' : `${st.peers} Link${st.peers === 1 ? '' : 's'}`;
  const play = st.startStopSync ? (st.playing ? ' · playing' : ' · stopped') : '';
  const held = cfg.mode === 'lead' && (st.held === 'standby' || (isStandbyNow() && !st.lead)) ? ' · STANDBY — follows until this computer is LIVE; the LIVE computer leads' : '';
  return `${peers} · ${st.tempo.toFixed(2)} BPM${play}${held || (cfg.mode === 'lead' && st.lastLead ? ` · last: ${st.lastLead}` : '')}`;
}

// ---- the loop

let running = false;
let polling = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let pushed = '';
let rtt = 0;

function kick(): void {
  if (!running) return;
  if (timer) clearTimeout(timer);
  timer = setTimeout(tick, 0);
}

async function tick(): Promise<void> {
  if (polling) return;
  polling = true;
  let next = 500;
  const c = abletonLinkConfig();
  try {
    const want = JSON.stringify({ enabled: c.on, lead: c.mode === 'lead', startStopSync: c.startStop, quantum: c.quantum });
    if (want !== pushed) {
      const st = await invoke<LinkState>('abletonLinkConfigure', [JSON.parse(want)]);
      const first = pushed === '';
      pushed = want;
      // a STANDBY computer (BACKUP [0.43.0]) is kept a FOLLOWer by the host: LEAD is its wish for a takeover
      const lead = c.mode === 'lead' ? (isStandbyNow() && !st.lead ? 'LEAD at a takeover — this computer is STANDBY and follows until then' : 'LEAD — StruKture’s song is the session’s clock') : 'FOLLOW — listening';
      if (!(first && !c.on)) log('info', 'ableton link', c.on ? `Ableton Link enabled · ${lead}${c.startStop ? ' · START/STOP' : ''}${st.built ? '' : ' · this build has no Ableton Link'}` : 'Ableton Link disabled');
      useAbletonLink.setState({ state: c.on ? st : null, at: performance.now(), error: '' });
    }
    if (c.on) {
      const t0 = performance.now();
      let st: LinkState;
      const A = E.A;
      // (a FILLER [0.58.0] has no song to lead with: its timing is its own drawing tempo — the session keeps its own)
      if (c.mode === 'lead' && A && useApp.getState().ready && !fillerRunning()) {
        const playing = useTransport.getState().playing;
        const frame = leadFrame(A, heardPosAt(t0), clockRate(), playing);
        st = await invoke<LinkState>('abletonLinkLead', [{ ...frame, ageMs: rtt / 2, alignBeat: playing, toleranceMs: 8 }]);
      } else {
        st = await invoke<LinkState>('abletonLinkState', []);
      }
      const t1 = performance.now();
      rtt = t1 - t0;
      useAbletonLink.setState({ state: st, at: t0 + rtt / 2, error: '' });
      next = 100;
    }
  } catch (e) {
    useAbletonLink.setState({ error: `Ableton Link · the host does not answer (${(e as Error).message})` });
    pushed = '';
    next = 1500;
  }
  polling = false;
  if (running) timer = setTimeout(tick, next);
}

/** Boot (desktop): apply the project's Ableton Link settings and keep the session read. Returns the stop. */
export function startAbletonLink(): () => void {
  if (!isNative() || running) return () => {};
  running = true;
  kick();
  // a project load replaces the settings: apply its Ableton Link block
  const unsub = useSettings.subscribe((s, prev) => { if (s.set.abletonLink !== prev.set.abletonLink) kick(); });
  return () => {
    running = false;
    if (timer) clearTimeout(timer);
    unsub();
  };
}
