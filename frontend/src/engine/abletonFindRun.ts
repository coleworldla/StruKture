/**
 * FIND IN SET [0.56.0] — the song's audio found in the Live Set: the set's stretch where the song should be (around the
 * locator its name matches, else the whole set) rendered from the set's own audio in two-minute pieces (the host's
 * renderLiveMix, 22.05 kHz — engine/abletonRender.ts plans each piece), each piece heard as onset features and laid on
 * the set's timeline; the song's music channel matched against it (engine/abletonFind.ts, in a worker); a minute of
 * the set rendered again where the song's windows agree best, for the start to the millisecond; and the start put on
 * the set's beat when it is within 15 ms of one (a show MD cuts a timecode file on a beat). A weak match near the
 * locator is tried against the whole set too.
 *
 * The renders go to `<home>/Live Sets/<set>/_find/listen.wav`, over and over (nothing to clean up); the set's timeline
 * is kept a few minutes, so the next song of a batch hears no piece twice.
 */
import { alsClock, type AlsSet } from './ableton';
import { findRegion, snapToBeat, startLabel } from './abletonPlan';
import { nearSet, planSongMix, resolveSources } from './abletonRender';
import { emptyFeat, FIND_HOP, layFeat, runFindOp, verdictOf, type Feat, type FindMatch, type FindOp, type FindVerdict } from './abletonFind';
import FindWorker from './abletonFind.worker?worker&inline';
import type { FindReply, FindRequest } from './abletonFind.worker';
import { invoke, isNative } from '@/bridge/juce';
import { basename, dirname, fs, join, safeFileName } from '@/persist/fs';
import { usePrefs } from '@/persist/prefs';

export interface FindResult {
  /** the song's 0:00 on the set's clock, and its beat (on the beat when `snapped`) */
  startSec: number;
  startBeat: number;
  snapped: boolean;
  /** how far the beat moved it (ms) */
  snapMs: number;
  label: string;
  /** the whole song's correlation there, and the next best place more than 2 s away */
  peak: number;
  second: number;
  secondAtSec: number | null;
  windows: number;
  agree: number;
  verdict: FindVerdict;
  /** the 1 ms correction (ms) and its correlation — null when the minute did not agree well enough to refine */
  fineMs: number | null;
  fineCorr: number;
  /** where it listened: around a locator, or the whole set */
  where: 'near' | 'whole';
  around: string | null;
  /** seconds of the set heard, and how long it took */
  heardSec: number;
  ms: number;
  notes: string[];
}

export interface FindProgress { step: 'render' | 'match' | 'check'; done: number; of: number; text: string }

/** the song's music as mono samples (its music channel when it has one — the buffer is that channel already) */
export interface SongAudio { pcm: Float32Array; sr: number; dur: number }

export interface FindDeps {
  /** render a plan (renderLiveMix's JSON) to its `out` */
  render: (plan: unknown) => Promise<{ ok?: boolean; error?: string; missing?: string[] }>;
  /** a rendered file, decoded, as mono samples */
  decode: (path: string) => Promise<{ pcm: Float32Array; sr: number } | null>;
  exists: (path: string) => Promise<boolean>;
  mkdir: (dir: string) => Promise<void>;
  /** a step of the measure (the worker; the page itself where there is none) */
  op: <T>(r: FindOp) => Promise<T>;
}

const CHUNK = 120;
const PAD = 0.5;
const RATE = 22050;
const FINE_MARGIN = 40;

/** the mean of a buffer's channels (one channel: itself) */
export function monoOf(buf: Pick<AudioBuffer, 'numberOfChannels' | 'getChannelData' | 'length'>): Float32Array {
  if (buf.numberOfChannels <= 1) return buf.getChannelData(0);
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += d[i]; }
  for (let i = 0; i < out.length; i++) out[i] /= buf.numberOfChannels;
  return out;
}

// ---------- the worker ----------

let worker: Worker | null = null;
let workerFailed = false;
let seq = 0;
const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

function opInWorker<T>(r: FindOp): Promise<T> {
  if (!worker && !workerFailed) {
    try {
      worker = new FindWorker({ name: 'strukture-find-in-set' });
      worker.onmessage = (e: MessageEvent<FindReply>) => {
        const p = pending.get(e.data.id);
        if (!p) return;
        pending.delete(e.data.id);
        if (e.data.ok) p.resolve(e.data.value); else p.reject(new Error(e.data.message));
      };
      worker.onerror = () => { for (const p of pending.values()) p.reject(new Error('the FIND IN SET worker stopped')); pending.clear(); worker?.terminate(); worker = null; workerFailed = true; };
    } catch { workerFailed = true; worker = null; }
  }
  if (!worker) return Promise.resolve(runFindOp(r) as T);
  const id = ++seq;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
    worker!.postMessage({ ...r, id } as FindRequest);
  });
}

async function defaultDeps(): Promise<FindDeps> {
  const { decodePath } = await import('./songs');
  return {
    render: (plan) => invoke('renderLiveMix', [JSON.stringify(plan)]),
    decode: async (path) => { const b = await decodePath(path, 'FIND IN SET'); return b ? { pcm: monoOf(b), sr: b.sampleRate } : null; },
    exists: async (p) => { try { const st = await fs().stat(p); return st.exists && st.isFile; } catch { return false; } },
    mkdir: (d) => fs().mkdir(d),
    op: opInWorker,
  };
}

// ---------- the set's timeline ----------

/** timelines heard lately: a batch, or a second try, hears no piece twice */
const timelines: { key: string; from: number; to: number; feat: Feat; heard: number; missing: string[]; at: number }[] = [];
const KEEP_MS = 10 * 60 * 1000;
export const forgetFindCache = () => { timelines.length = 0; };

/** where the renders go: the set's folder in the StruKture home's Live Sets */
export function findFolder(setPath: string): string {
  const home = usePrefs.getState().home;
  return join(join(join(home || dirname(setPath), 'Live Sets'), safeFileName(basename(setPath).replace(/\.als$/i, ''), 'Live Set')), '_find');
}

async function renderPiece(set: AlsSet, setPath: string, a: number, b: number, d: FindDeps, out: string, existsCache: Map<string, boolean>, missing: Set<string>): Promise<{ pcm: Float32Array; sr: number } | null> {
  const clock = alsClock(set.tempo);
  const plan = planSongMix(set, clock.beat(a), clock.beat(b), 'main', clock);
  const setDir = dirname(setPath);
  const paths = [...new Set(plan.sources.flatMap((x) => [nearSet(setDir, x.rel, join), x.abs]).filter(Boolean))];
  for (const p of paths) if (!existsCache.has(p)) existsCache.set(p, await d.exists(p));
  const r = resolveSources(plan, setDir, (p) => existsCache.get(p) === true, join);
  for (const m of r.missing) missing.add(m);
  if (!r.sources.length) return null;
  const answer = await d.render({ out, sampleRate: RATE, duration: plan.duration, bits: 16, sources: r.sources.map((x) => ({ path: x.path, gainL: x.gainL, gainR: x.gainR, segments: x.segments.map((g) => [g.outStart, g.outEnd, g.srcStart, g.rate]) })) });
  if (!answer?.ok) {
    if (answer?.error === 'cancelled') throw new Error('stopped');
    throw new Error(`the set's audio could not be rendered (${answer?.error || 'no answer'})`);
  }
  for (const m of answer.missing ?? []) missing.add(m);
  return d.decode(out);
}

/** The set's onset features from `from` to `to` seconds, heard in two-minute pieces (kept for the next song). */
async function timeline(set: AlsSet, setPath: string, key: string, from: number, to: number, d: FindDeps, o: { onProgress?: (p: FindProgress) => void; cancelled?: () => boolean }): Promise<{ feat: Feat; heard: number; missing: string[] }> {
  const now = Date.now();
  for (let i = timelines.length - 1; i >= 0; i--) if (now - timelines[i].at > KEEP_MS) timelines.splice(i, 1);
  const have = timelines.find((x) => x.key === key && x.from <= from + 1e-6 && x.to >= to - 1e-6);
  if (have) {
    have.at = now;
    const at = Math.round((from - have.from) / FIND_HOP), n = Math.round((to - from) / FIND_HOP);
    const data = new Float32Array(have.feat.bands * n);
    for (let b = 0; b < have.feat.bands; b++) data.set(have.feat.data.subarray(b * have.feat.frames + at, b * have.feat.frames + at + n), b * n);
    return { feat: { ...have.feat, frames: n, data }, heard: 0, missing: have.missing };
  }
  const feat = emptyFeat(Math.round((to - from) / FIND_HOP));
  const folder = findFolder(setPath);
  await d.mkdir(dirname(dirname(folder))).catch(() => undefined);
  await d.mkdir(dirname(folder)).catch(() => undefined);
  await d.mkdir(folder);
  const out = join(folder, 'listen.wav');
  const existsCache = new Map<string, boolean>();
  const missing = new Set<string>();
  const pieces = Math.max(1, Math.ceil((to - from) / CHUNK - 1e-9));
  let heard = 0;
  for (let k = 0; k < pieces; k++) {
    if (o.cancelled?.()) throw new Error('stopped');
    const c0 = from + k * CHUNK, c1 = Math.min(to, c0 + CHUNK);
    o.onProgress?.({ step: 'render', done: k, of: pieces, text: `listening to the set ${k + 1}/${pieces}` });
    const r0 = Math.max(0, c0 - PAD);
    const got = await renderPiece(set, setPath, r0, c1 + PAD, d, out, existsCache, missing);
    heard += c1 - c0;
    if (!got) continue;
    const part = await d.op<Feat>({ op: 'features', pcm: got.pcm, sr: got.sr, from: c0 - r0, to: c1 - r0 });
    layFeat(feat, part, Math.round((c0 - from) / FIND_HOP));
  }
  timelines.push({ key, from, to, feat, heard, missing: [...missing], at: Date.now() });
  if (timelines.length > 4) timelines.shift();
  return { feat, heard, missing: [...missing] };
}

// ---------- finding ----------

let running = false;
export const findRunning = () => running;

/**
 * Where `song` starts in the set: around the locator its name matches (or `near`), else — or when that is a weak
 * match — the whole set. `setPath` is the .als on disk (its folder holds the set's audio).
 */
export async function findInSet(set: AlsSet, setPath: string, song: { name: string; audio: SongAudio }, o: { near?: string | null; onProgress?: (p: FindProgress) => void; cancelled?: () => boolean; setKey?: string } = {}, deps?: FindDeps): Promise<FindResult> {
  if (running) throw new Error('FIND IN SET is already listening');
  if (!deps && !isNative()) throw new Error('the desktop app renders the set\'s audio to listen to it — this one cannot');
  if (!setPath) throw new Error('a dropped set carries no folder, and its audio is in the set\'s Samples folder — pick the .als from disk');
  if (!(song.audio.dur > 1) || !song.audio.pcm.length) throw new Error(`"${song.name}" has no audio to listen to yet — load it first`);
  running = true;
  const t0 = Date.now();
  try {
    const d = deps ?? (await defaultDeps());
    const clock = alsClock(set.tempo);
    const key = o.setKey ?? setPath;
    const dur = song.audio.dur;
    o.onProgress?.({ step: 'match', done: 0, of: 1, text: `hearing "${song.name}"` });
    const stopIf = () => { if (o.cancelled?.()) throw new Error('stopped'); };
    const songFeat = await d.op<Feat>({ op: 'features', pcm: song.audio.pcm, sr: song.audio.sr });
    stopIf();
    const round = (x: number) => Math.round(x / FIND_HOP) * FIND_HOP;
    const tryRegion = async (from0: number, to0: number, whole: boolean) => {
      const from = Math.max(0, Math.floor(from0 / FIND_HOP) * FIND_HOP), to = round(Math.max(to0, from + dur + 1));
      const tl = await timeline(set, setPath, key, from, to, d, o);
      stopIf();
      o.onProgress?.({ step: 'match', done: 0, of: 1, text: `matching "${song.name}" against ${whole ? 'the whole set' : 'the set'}` });
      const m = await d.op<FindMatch | null>({ op: 'match', timeline: tl.feat, song: songFeat, dur, coarse: whole ? 4 : 1 });
      stopIf();
      return { m, from, tl, whole };
    };
    const region = findRegion(set, clock, { name: song.name, dur, near: o.near ?? null });
    let r = await tryRegion(region.from, region.to, !region.around);
    let heard = r.tl.heard;
    const weak = (x: typeof r) => !x.m || verdictOf(x.m.peak, x.m.second, x.m.windows) === 'weak';
    const triedWhole = !!region.around && weak(r);
    if (triedWhole) {
      stopIf();
      const all = findRegion(set, clock, { name: '', dur });
      const w = await tryRegion(all.from, all.to, true);
      heard += w.tl.heard;
      if (w.m && (!r.m || w.m.peak > r.m.peak + 0.02)) r = w;
    }
    const m = r.m;
    if (!m) throw new Error(`"${song.name}" is longer than the set — it cannot be a stretch of it`);
    let startSec = r.from + m.at;
    // the minute where the windows agree best, to the millisecond
    o.onProgress?.({ step: 'check', done: 0, of: 1, text: 'checking it to the millisecond' });
    let fineMs: number | null = null, fineCorr = 0;
    const notes: string[] = [];
    const agree = m.windows.filter((x) => x.agrees).length;
    if (agree) {
      const a = startSec + m.stretch.from - FINE_MARGIN / 1000, b = startSec + m.stretch.to + FINE_MARGIN / 1000;
      if (a >= 0) {
        const folder = findFolder(setPath);
        stopIf();
        const got = await renderPiece(set, setPath, a, b, d, join(folder, 'listen.wav'), new Map(), new Set());
        stopIf();
        heard += b - a;
        if (got) {
          const f = await d.op<{ ms: number; corr: number }>({ op: 'fine', song: song.audio.pcm, songSr: song.audio.sr, from: m.stretch.from, to: m.stretch.to, set: got.pcm, setSr: got.sr, margin: FINE_MARGIN });
          stopIf();
          fineCorr = f.corr;
          if (f.corr >= 0.2 && Math.abs(f.ms) < FINE_MARGIN - 0.5) { fineMs = f.ms; startSec += f.ms / 1000; }
          else notes.push(`the millisecond check did not agree well enough (${f.corr.toFixed(2)}) — the start is as the 10 ms pass heard it`);
        }
      }
    }
    const snap = snapToBeat(clock, startSec);
    if (r.tl.missing.length) notes.push(`${r.tl.missing.length} of the set's audio files ${r.tl.missing.length === 1 ? 'is' : 'are'} not next to it (${r.tl.missing.slice(0, 2).join(', ')}${r.tl.missing.length > 2 ? '…' : ''}) — not heard`);
    if (r.whole && region.around) notes.push(`it did not match well near ${region.around.name} — heard against the whole set`);
    const verdict = verdictOf(m.peak, m.second, m.windows);
    if (verdict === 'weak') notes.push(triedWhole || !region.around ? 'nothing in the set matches it well — is it from this set, and is its music channel the right one?' : `it matches weakly near ${region.around.name}`);
    return {
      startSec: snap.sec, startBeat: snap.beat, snapped: snap.snapped, snapMs: Number((snap.by * 1000).toFixed(2)), label: startLabel(set, clock, snap.beat),
      peak: Number(m.peak.toFixed(3)), second: Number(m.second.toFixed(3)), secondAtSec: Number.isFinite(m.secondAt) ? Number((r.from + m.secondAt).toFixed(2)) : null,
      windows: m.windows.length, agree, verdict, fineMs: fineMs == null ? null : Number(fineMs.toFixed(2)), fineCorr: Number(fineCorr.toFixed(3)),
      where: r.whole ? 'whole' : 'near', around: r.whole ? null : region.around?.name ?? null,
      heardSec: Math.round(heard), ms: Date.now() - t0, notes,
    };
  } finally { running = false; }
}

/** STOP: the piece under way stops (the render at its next piece) */
export function stopFindInSet(): void {
  if (isNative()) void invoke('cancelLiveMix', []).catch(() => undefined);
}

/** "STRONG — match 0.61, 62 of 66 windows agree, next best 0.18": the result in the dialog's and the LOG's words */
export function describeFind(r: Pick<FindResult, 'verdict' | 'peak' | 'agree' | 'windows' | 'second'>): string {
  return `${r.verdict.toUpperCase()} — match ${r.peak.toFixed(2)}, ${r.agree} of ${r.windows} windows agree, next best place ${r.second.toFixed(2)}`;
}
