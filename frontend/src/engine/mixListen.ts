/**
 * DECK SYNC › MIX — StruKture listens to the DJ's mix and follows the set-list song it hears.
 *
 * For rigs that do not speak Pro DJ Link (Serato, Traktor, turntables — a DJ who brings a laptop):
 * the mixer's booth or record out goes into an input of this computer (the REALTIME capture), the
 * native host measures it 30 times a second exactly as the analysis measures a song
 * (MixFeatureTap), and the recogniser (engine/mixTrack.ts, in a worker) says which song plays,
 * where and how fast. That becomes a deck — MIX — which DECK SYNC follows like a player, and a
 * second one — MIX 2 — while a blend brings the next song in.
 *
 * MIX TEST makes a two-minute mix out of the set list's own songs (pitched, blended with the bass
 * cut, a hot cue, a hard cut) and runs it through the same path, so how well the songs are told
 * apart is measured before a mixer is ever plugged in.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { useApp, type Song } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { log } from '@/log/log';
import MixWorker from './mixTrack.worker?worker&inline';
import type { MixMessage, MixRequest } from './mixTrack.worker';
import type { MixGuess, MixReport, MixSong } from './mixTrack';
import { renderMix, runMixBench, type BenchResult, type MixItem } from './mixBench';
import { MIX_NEXT_PLAYER, MIX_PLAYER, type DjDeck } from './deckMatch';
import type { Analysis } from './analysis';
import { analysisForSong } from './songAnalysisLookup';
import { linkFollowing, useAbletonLink } from './abletonLink';

interface MixFeaturesReply {
  ok?: boolean;
  active?: boolean;
  enabled?: boolean;
  generation?: number;
  sampleRate?: number;
  frameSamples?: number;
  base?: number;
  first?: number;
  next?: number;
  frames?: number[];
}

export interface MixTestState {
  running: boolean;
  /** what it is doing, or why it could not */
  note: string;
  lines: string[];
  result: BenchResult | null;
}

interface MixListenState {
  /** frames arrive from the capture and the recogniser runs */
  listening: boolean;
  report: MixReport | null;
  /** performance.now() at the start of the report's newest frame */
  reportWall: number;
  /** set-list songs the recogniser listens for, and the names of those it cannot (no analysis) */
  known: number;
  unknown: string[];
  /** why it is not listening */
  status: string;
  test: MixTestState | null;
}

export const useMixListen = create<MixListenState>(() => ({ listening: false, report: null, reportWall: 0, known: 0, unknown: [], status: '', test: null }));

const config = () => normalizeDeckSync(useSettings.getState().set.deckSync);

// ---- the set list as the recogniser knows it

/** per song id: its analysis curves; null = no analysis yet (asked again later) */
const curves = new Map<string, MixSong | null>();

export function mixSongOf(song: Pick<Song, 'id' | 'name'>, A: Pick<Analysis, 'C' | 'dur' | 'sr'>): MixSong | null {
  const { low, mid, high } = A.C ?? {};
  if (!low?.length || !mid?.length || !high?.length) return null;
  const fps = A.sr > 0 ? A.sr / Math.max(1, Math.floor(A.sr / 30)) : 30;
  return { id: song.id, name: song.name, low, mid, high, fps, dur: A.dur };
}

async function knownSongs(retry: boolean): Promise<MixSong[]> {
  // (a FILLER [0.58.0] has no music for MIX to hear)
  const songs = useApp.getState().songs.filter((s) => !s.filler);
  for (const s of songs) {
    if (curves.get(s.id) || (curves.has(s.id) && !retry)) continue;
    const A = await analysisForSong(s.id).catch(() => null);
    curves.set(s.id, A ? mixSongOf(s, A) : null);
  }
  const list = songs.map((s) => curves.get(s.id)).filter((m): m is MixSong => !!m);
  useMixListen.setState({ known: list.length, unknown: songs.filter((s) => !curves.get(s.id)).map((s) => s.name) });
  return list;
}

// ---- listening

let worker: Worker | null = null;
let generation = -1;
let base = 0;
let nextFrame = 0;
let period = 1 / 30;
/** the newest frame fetched and when it started (performance.now()) */
let anchorFrame = 0;
let anchorWall = 0;
let songsSent = '';
let songsCheckedAt = -1e9;
let captureAsked = false;
/** the Ableton Link session tempo last passed on (0: not following one) */
let linkTempoSeen = 0;
let running = false;
let polling = false;
let timer: ReturnType<typeof setTimeout> | null = null;

function post(r: MixRequest, transfer: Transferable[] = []): void { worker?.postMessage(r, transfer); }

/** What MIX says in the LOG: each song it locks on, moves to, holds or lets go — the record of a rig test. */
export function mixChangeLine(prev: MixReport | null, next: MixReport): string {
  const a = prev?.lead ?? null, b = next.lead;
  const at = (g: MixGuess) => `at ${g.posSec.toFixed(1)} s, ${g.rate >= 1 ? '+' : ''}${((g.rate - 1) * 100).toFixed(1)} %, match ${g.score.toFixed(2)}`;
  if (b && (!a || a.id !== b.id)) return a ? `MIX · moved from “${a.name}” to “${b.name}” ${at(b)}` : `MIX · hears “${b.name}” ${at(b)}`;
  if (b && a && Math.abs(b.posSec - a.posSec) > 1 && b.playing && a.playing) return `MIX · “${b.name}” jumped to ${b.posSec.toFixed(1)} s (a cue, a loop)`;
  if (a && !b) return `MIX · let “${a.name}” go — no set-list song heard`;
  if (prev && prev.state !== next.state && b) {
    if (next.state === 'lost') return `MIX · “${b.name}” stopped matching — holding`;
    if (next.state === 'silent') return `MIX · silent — “${b.name}” held at ${b.posSec.toFixed(1)} s`;
    if (next.state === 'locked' && (prev.state === 'lost' || prev.state === 'silent')) return `MIX · “${b.name}” heard again ${at(b)}`;
  }
  return '';
}

function logChange(prev: MixReport | null, next: MixReport): void {
  const line = mixChangeLine(prev, next);
  if (line) log('info', 'deck sync', line);
}

/**
 * Ableton Link (FOLLOW): Serato and Traktor share the master deck's tempo the moment the DJ moves the
 * pitch. The recogniser's own measure of the speed needs seconds of sound to see it; the move goes to
 * it straight away, and the sound then confirms it.
 */
function passLinkTempo(): void {
  const st = useAbletonLink.getState().state;
  if (!st || !linkFollowing(st)) { linkTempoSeen = 0; return; }
  if (linkTempoSeen > 0) {
    const k = st.tempo / linkTempoSeen;
    if (Math.abs(k - 1) > 0.0002 && Math.abs(k - 1) <= 0.1) post({ type: 'tempo', k });
  }
  linkTempoSeen = st.tempo;
}

function ensureWorker(): boolean {
  if (worker) return true;
  try { worker = new MixWorker({ name: 'strukture-mix' }); } catch { return false; }
  worker.onmessage = (event: MessageEvent<MixMessage>) => {
    const m = event.data;
    if (m.type === 'report') {
      const frame = base + m.report.frame;
      logChange(useMixListen.getState().report, m.report);
      useMixListen.setState({ report: m.report, reportWall: anchorWall - (anchorFrame - frame) * period * 1000 });
    } else if (m.type === 'error') {
      log('warn', 'deck sync', `MIX · ${m.message}`);
    }
  };
  worker.onerror = (e) => {
    log('warn', 'deck sync', `MIX recogniser stopped · ${e.message || 'worker error'} — starting it again`);
    worker?.terminate();
    worker = null;
    generation = -1;
    songsSent = '';
  };
  return true;
}

async function sendSongs(retry: boolean): Promise<void> {
  songsCheckedAt = performance.now();
  const list = await knownSongs(retry);
  const sig = list.map((m) => `${m.id}:${m.low.length}`).join('|');
  if (sig === songsSent) return;
  songsSent = sig;
  post({ type: 'songs', songs: list });
}

async function stopListening(): Promise<void> {
  captureAsked = false;
  if (!useMixListen.getState().listening && !worker) return;
  post({ type: 'stop' });
  worker?.terminate();
  worker = null;
  generation = -1;
  songsSent = '';
  useMixListen.setState({ listening: false, report: null, status: '' });
  if (isNative()) {
    try { await invoke('realtimeMixFeatures', [{ enable: false }]); } catch { /* an older host */ }
  }
}

async function poll(): Promise<void> {
  if (polling) return;
  polling = true;
  let next = 100;
  try {
    const c = config();
    if (!c.mix || !isNative()) {
      await stopListening();
      next = 500;
    } else {
      const { useRealtime, startRealtimeCapture } = await import('./realtime');
      const rt = useRealtime.getState();
      if (!rt.capturing) {
        if (!captureAsked) {
          captureAsked = true;
          log('info', 'deck sync', 'MIX · starting the REALTIME capture to listen to the mix');
          void startRealtimeCapture();
        }
        useMixListen.setState({ listening: false, status: 'the capture is off — start it to listen (REALTIME › CAPTURE, or START LISTENING)' });
        next = 500;
      } else if (!ensureWorker()) {
        useMixListen.setState({ listening: false, status: 'the recogniser could not start' });
        next = 2000;
      } else {
        if (!songsSent || performance.now() - songsCheckedAt > 15000) await sendSongs(performance.now() - songsCheckedAt > 15000);
        const t0 = performance.now();
        const r = await invoke<MixFeaturesReply>('realtimeMixFeatures', [{ enable: true, channels: c.mixChannels, since: nextFrame, maxFrames: 900 }]);
        const t1 = performance.now();
        if (r?.ok && r.sampleRate && r.frameSamples && r.generation != null) {
          if (r.generation !== generation) {
            // a new stream (the capture restarted, the rate changed, MIX switched on): the recogniser starts over
            generation = r.generation;
            base = r.base ?? 0;
            period = r.frameSamples / r.sampleRate;
            post({ type: 'start', period, base });
            linkTempoSeen = 0;
            useMixListen.setState({ report: null });
          }
          const values = r.frames ?? [];
          if (values.length && r.next != null && r.first != null) {
            const latency = rt.snapshot?.latencyMs ?? 0;
            anchorFrame = r.next - 1;
            // the newest frame finished about now (less half the round trip and the input's latency); it started a frame before
            anchorWall = t1 - (t1 - t0) / 2 - latency - period * 1000;
            passLinkTempo();
            const frames = Float32Array.from(values);
            post({ type: 'frames', frames, first: r.first }, [frames.buffer]);
            nextFrame = r.next;
          }
          useMixListen.setState({ listening: true, status: '' });
        } else {
          useMixListen.setState({ listening: false, status: 'waiting for the capture' });
          next = 300;
        }
      }
    }
  } catch (e) {
    useMixListen.setState({ listening: false, status: `the host does not answer · ${(e as Error).message}` });
    next = 1000;
  }
  polling = false;
  if (running) timer = setTimeout(poll, next);
}

/** Boot (desktop): listen whenever DECK SYNC › MIX is on. Returns the stop. */
export function startMixListen(): () => void {
  if (!isNative() || running) return () => {};
  running = true;
  timer = setTimeout(poll, 0);
  // a new set list: the recogniser hears about it at once
  const unsub = useApp.subscribe((s, prev) => { if (s.songs !== prev.songs && worker) void sendSongs(false); });
  return () => {
    running = false;
    if (timer) clearTimeout(timer);
    unsub();
    void stopListening();
  };
}

// ---- the decks DECK SYNC sees

function deckOf(g: MixGuess, player: number, lead: boolean, ageMs: number, songs: Song[], link: boolean): DjDeck {
  const song = songs.find((s) => s.id === g.id);
  const bpm = song?.bpm ?? 0;
  const age = Math.max(0, ageMs);
  const rate = g.rate;
  return {
    player, name: lead ? 'MIX' : 'MIX 2', ip: '',
    playing: g.playing, playState: g.playing ? 3 : 5,
    onAir: lead, onAirFromMixer: false, master: lead, synced: false,
    pitchPercent: (rate - 1) * 100, trackBpm: bpm, effectiveBpm: bpm * rate, beat: 0, beatInBar: 0,
    positionSec: g.playing ? g.posSec + (rate * age) / 1000 : g.posSec,
    positionKnown: true,
    // a lost match is only dead reckoning: FOLLOW holds (as for a deck that went quiet)
    seenAgeMs: g.stale ? 5000 : age,
    precise: false, gridTimed: false,
    trackLengthSec: song?.dur ?? 0, playingForMs: null, onAirForMs: null, statusAgeMs: age,
    track: {
      state: 'ok', error: '', sourcePlayer: 0, slot: 0, trackType: 0, rekordboxId: 0,
      title: g.name, artist: '', album: '', key: '', genre: '', durationSec: song?.dur ?? 0, bpm, beats: 0, firstBeatSec: null, trackKey: '', waveform: '',
    },
    mix: { songId: g.id, score: g.score, margin: g.margin, lead, link },
  };
}

/** MIX and MIX 2 as decks, their playheads run on to `nowMs`. */
export function mixDecks(nowMs = performance.now()): DjDeck[] {
  const { report, reportWall, listening } = useMixListen.getState();
  if (!listening || !report || !config().mix) return [];
  const songs = useApp.getState().songs;
  const age = nowMs - reportWall;
  const link = linkFollowing();
  const out: DjDeck[] = [];
  if (report.lead) out.push(deckOf(report.lead, MIX_PLAYER, true, age, songs, link));
  if (report.next) out.push(deckOf(report.next, MIX_NEXT_PLAYER, false, age, songs, link));
  return out;
}

/** One line for the panel: what MIX hears. */
export function mixLine(s: Pick<MixListenState, 'listening' | 'report' | 'status' | 'known' | 'unknown'>): string {
  if (!s.listening) return s.status || 'not listening';
  const r = s.report;
  if (!r) return 'listening…';
  const level = `${Math.round(r.levelDb)} dB`;
  if (r.state === 'silent') return `silent (${level})${r.lead ? ` — ${r.lead.name} held at ${r.lead.posSec.toFixed(1)} s` : ''}`;
  if (r.state === 'locked' && r.lead) return `hears ${r.lead.name} · match ${r.lead.score.toFixed(2)} · ${level}`;
  if (r.state === 'lost' && r.lead) return `lost ${r.lead.name} — holding (${r.note}) · ${level}`;
  return `${r.note} · ${s.known} song${s.known === 1 ? '' : 's'} to listen for · ${level}`;
}

// ---- MIX TEST

/**
 * The test mix: up to three songs as a DJ might play them — the first pitched up 3 % and faded out
 * under the second, which comes in with its bass cut, pitched down 2 %, and jumps to a hot cue;
 * then a hard cut to the third. Each part stays inside its song.
 */
export function mixTestPlan(songs: { song: number; dur: number }[]): MixItem[] {
  const items: MixItem[] = [];
  const room = (dur: number, cue: number, rate: number) => Math.max(0, (dur - 1 - cue) / rate);
  const [a, b, c] = songs;
  if (!a) return items;
  if (!b) {
    const cue = a.dur * 0.25, jumpTo = a.dur * 0.6;
    const until = Math.min(70, room(a.dur, cue, 1.03));
    const jumps = until > 40 && room(a.dur, jumpTo, 1.03) > until - 35 ? [{ at: 35, to: jumpTo }] : [];
    items.push({ song: a.song, cue, at: 0, until, rate: 1.03, jumps });
    return items;
  }
  const aCue = a.dur * 0.3;
  items.push({ song: a.song, cue: aCue, at: 0, until: Math.min(45, room(a.dur, aCue, 1.03)), rate: 1.03, fadeOut: 10 });
  const bStart = Math.max(10, items[0].until - 10);
  const bCue = b.dur * 0.15, bJump = b.dur * 0.55;
  const bLen = Math.min(60, room(b.dur, bCue, 0.98));
  const jumpAt = bStart + 35;
  const canJump = bLen > 40 && room(b.dur, bJump, 0.98) > bLen - 35;
  items.push({ song: b.song, cue: bCue, at: bStart, until: bStart + bLen, rate: 0.98, fadeIn: 8, bassCutUntil: bStart + 10, jumps: canJump ? [{ at: jumpAt, to: bJump }] : [] });
  if (c) {
    const cCue = c.dur * 0.4;
    const at = items[1].until;
    items.push({ song: c.song, cue: cCue, at, until: at + Math.min(30, room(c.dur, cCue, 1)), rate: 1 });
  }
  return items.filter((it) => it.until > it.at + 5);
}

function monoOf(buf: AudioBuffer): Float32Array {
  const n = buf.length, ch = buf.numberOfChannels;
  if (ch === 1) return buf.getChannelData(0).slice();
  const out = new Float32Array(n);
  for (let c = 0; c < ch; c++) {
    const d = buf.getChannelData(c);
    for (let i = 0; i < n; i++) out[i] += d[i] / ch;
  }
  return out;
}

async function audioOf(song: Song): Promise<AudioBuffer | null> {
  const { songDataFor } = await import('./state');
  const buf = songDataFor(song.id).buffer;
  if (buf) return buf;
  if (!song.source || song.missing) return null;
  const { decodePath } = await import('./songs');
  return decodePath(song.source, song.name).catch(() => null);
}

function benchInWorker(pcm: Float32Array, sampleRate: number, items: MixItem[], songs: MixSong[]): Promise<BenchResult> {
  return new Promise((resolve, reject) => {
    let w: Worker;
    try { w = new MixWorker({ name: 'strukture-mix-test' }); } catch {
      resolve(runMixBench({ pcm, sampleRate, items, dur: pcm.length / sampleRate }, songs));
      return;
    }
    w.onmessage = (event: MessageEvent<MixMessage>) => {
      const m = event.data;
      if (m.type === 'bench') { w.terminate(); resolve(m.result); }
      else if (m.type === 'error') { w.terminate(); reject(new Error(m.message)); }
    };
    w.onerror = (e) => { w.terminate(); reject(new Error(e.message || 'the test stopped')); };
    w.postMessage({ type: 'bench', pcm, sampleRate, items, songs } satisfies MixRequest, [pcm.buffer]);
  });
}

const setTest = (t: Partial<MixTestState>) => useMixListen.setState((s) => ({ test: { running: false, note: '', lines: [], result: null, ...(s.test ?? {}), ...t } }));

/** MIX TEST: a mix of the set list's own songs through the live path; the result lines land in the panel. */
export async function runMixTest(): Promise<void> {
  if (useMixListen.getState().test?.running) return;
  setTest({ running: true, note: 'reading the set list’s analyses…', lines: [], result: null });
  try {
    const list = await knownSongs(true);
    if (!list.length) throw new Error('No song in the set list is analysed yet — analyse the songs first.');
    const app = useApp.getState();
    const activeId = app.songs[app.activeSong]?.id;
    const start = Math.max(0, list.findIndex((m) => m.id === activeId));
    const order = list.map((_, k) => (start + k) % list.length);
    const pcms: (Float32Array | null)[] = list.map(() => null);
    const picked: { song: number; dur: number }[] = [];
    let sampleRate = 0;
    for (const k of order) {
      if (picked.length >= 3) break;
      const song = app.songs.find((s) => s.id === list[k].id);
      if (!song) continue;
      setTest({ note: `reading “${song.name}”…` });
      const buf = await audioOf(song);
      if (!buf || (sampleRate && buf.sampleRate !== sampleRate)) continue;
      sampleRate = buf.sampleRate;
      pcms[k] = monoOf(buf);
      picked.push({ song: k, dur: buf.duration });
    }
    if (!picked.length) throw new Error('None of the analysed songs’ audio could be read — relink the files.');
    const items = mixTestPlan(picked);
    const mix = renderMix(pcms, sampleRate, items, { noiseDb: -66 });
    const names = picked.map((p) => `“${list[p.song].name}”`).join(', ');
    setTest({ note: `listening to a ${Math.round(mix.dur)} s test mix of ${names} against all ${list.length} analysed song${list.length === 1 ? '' : 's'}…` });
    const t0 = performance.now();
    const result = await benchInWorker(mix.pcm, sampleRate, items, list);
    const never = result.items.filter((r) => r.lockAfter == null).length;
    const verdict = result.wrongSec >= 1 ? `a song was mistaken for another for ${result.wrongSec.toFixed(1)} s — some of these songs sound alike to MIX`
      : never ? `${never} song${never === 1 ? ' was' : 's were'} never found — see below`
      : 'every song was found and none was mistaken for another';
    setTest({ running: false, note: `MIX TEST · ${Math.round(mix.dur)} s of mix in ${((performance.now() - t0) / 1000).toFixed(1)} s · ${verdict}`, lines: result.lines, result });
    log('info', 'deck sync', `MIX TEST · ${verdict}\n${result.lines.join('\n')}`);
  } catch (e) {
    setTest({ running: false, note: (e as Error).message, lines: [], result: null });
  }
}

/** test hook */
export function resetMixListenForTest(): void {
  curves.clear();
  useMixListen.setState({ listening: false, report: null, reportWall: 0, known: 0, unknown: [], status: '', test: null });
}
