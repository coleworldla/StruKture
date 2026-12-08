/**
 * IMPORT A LIVE SET [0.54.0] — a song's audio, worked out from the Live Set itself: every audio clip that plays in the
 * song's stretch on a track whose audio reaches the main output, as straight pieces (where in the song, where in its
 * file, at what rate) with the track's gains — the plan the host's renderLiveMix mixes into a WAV. Pure.
 *
 * What it hears as Live's main mix (A: what a set does that the one it was built on does not):
 *  - a track plays into the main output when its AudioOutputRouting is AudioOut/Main, or AudioOut/GroupTrack and its
 *    group plays into it; a track out to hardware (AudioOut/External/…) or anything else does not;
 *  - it plays while its Track On is on, and every group's above it: the Manual value, or its automation (an off REFS
 *    track stays off); with a track soloed in the set, only the soloed tracks (and what sits in a soloed group) play;
 *  - at its volume times every group's above it times the clip's own gain, and at its pan (as a balance, A); volume
 *    and pan automation, sends and return tracks, devices and instruments (MIDI tracks) are not in it;
 *  - a warped clip: arrangement beats → the clip's beats (its start, its loop) → the file's seconds through its warp
 *    markers (straight between them, the first and last segment carried on past the ends; a clip with one marker has no
 *    tempo of its own in the set and is left out, said); an unwarped clip plays its file in seconds from LoopStart
 *    (seconds), wrapping its loop every LoopEnd − LoopStart seconds — at the file's own speed;
 *  - a clip's pitch (transpose), its fades and Live's stretch modes are not: a warped clip that Live stretches plays
 *    here faster or slower, its pitch with it (a clip at its own tempo, as a playback set's stems are, plays as recorded).
 */
import { alsClock, type AlsAudioClip, type AlsClock, type AlsSet, type AlsTrack } from './ableton';

export interface MixSegment { outStart: number; outEnd: number; srcStart: number; rate: number }
export interface MixSource {
  /** the clip's file from the set's folder, and as the set saved it */
  rel: string;
  abs: string;
  track: string;
  gainL: number;
  gainR: number;
  segments: MixSegment[];
}
export interface MixPlan {
  duration: number;
  sources: MixSource[];
  /** the tracks heard, in the set's order */
  tracks: string[];
  clips: number;
  /** the tracks with clips in the stretch that are not heard, and why */
  silent: { track: string; why: string }[];
  notes: string[];
  /** [0.56.0] the arrangement beat the last clip played in the stretch ends at — the clips the mix has, and the ones Live
   *  plays there that it leaves out (a warped clip with one marker; with `'main'`, a MIDI track's notes for its
   *  instrument) — where the set's music ends (null: nothing plays) */
  lastBeat: number | null;
}

/** 'main': every audio track that plays into the main output; else one track's id (heard alone, whatever its routing) */
export type MixSource_ = 'main' | string;

const EPS = 1e-9;

/** the group a track sits in, by TrackGroupId */
function groupOf(set: AlsSet, t: AlsTrack): AlsTrack | null {
  return t.group ? set.tracks.find((g) => g.id === t.group && g.kind === 'group') ?? null : null;
}

/** why a track's audio does not reach the main output, or null when it does (through its groups) */
export function mainRouteBlock(set: AlsSet, t: AlsTrack): string | null {
  let cur: AlsTrack | null = t;
  for (let hops = 0; cur && hops < 64; hops++) {
    const out = cur.out || 'AudioOut/Main';
    if (/^AudioOut\/Main$/i.test(out) || /^AudioOut\/Master$/i.test(out)) return null;
    if (/^AudioOut\/GroupTrack$/i.test(out)) {
      const g = groupOf(set, cur);
      if (!g) return `${cur.name} goes to a group that is not there`;
      cur = g;
      continue;
    }
    if (/^AudioOut\/External/i.test(out)) return `${cur === t ? 'it goes' : `its group ${cur.name} goes`} out to hardware (${out.replace(/^AudioOut\/External\//, '')})`;
    return `${cur === t ? 'it goes' : `its group ${cur.name} goes`} to ${out.replace(/^AudioOut\//, '')}`;
  }
  return 'its groups loop';
}

/** the track and every group above it */
function chain(set: AlsSet, t: AlsTrack): AlsTrack[] {
  const out: AlsTrack[] = [];
  for (let cur: AlsTrack | null = t; cur && out.length < 64; cur = groupOf(set, cur)) out.push(cur);
  return out;
}

/**
 * Where a track plays in [b0, b1] (beats): its Track On and every group's above it — the Manual value, or the switch's
 * automation (on / off from each breakpoint on). Intervals in beats, in order.
 */
export function onIntervals(set: AlsSet, t: AlsTrack, b0: number, b1: number): [number, number][] {
  const tracks = chain(set, t);
  const switches = tracks.map((x) => {
    const env = x.mixer.onTarget ? x.envelopes.find((e) => e.target === x.mixer.onTarget) : undefined;
    return { manual: x.mixer.on, events: env?.events.slice().sort((a, b) => a.beat - b.beat) ?? [] };
  });
  const at = (beat: number) => switches.every((s) => {
    if (!s.events.length) return s.manual;
    let v = s.events[0].value;
    for (const e of s.events) { if (e.beat <= beat + EPS) v = e.value; else break; }
    return v !== 0;
  });
  const cuts = [...new Set([b0, b1, ...switches.flatMap((s) => s.events.map((e) => e.beat)).filter((b) => b > b0 + EPS && b < b1 - EPS)])].sort((a, b) => a - b);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [x, y] = [cuts[i], cuts[i + 1]];
    if (!at(x + (y - x) / 2)) continue;
    const last = out[out.length - 1];
    if (last && Math.abs(last[1] - x) < EPS) last[1] = y; else out.push([x, y]);
  }
  return out;
}

/** a warped clip's file second at a beat of its content: straight between warp markers, carried on past the ends */
export function warpSec(warp: readonly { sec: number; beat: number }[], beat: number): number {
  if (warp.length < 2) return warp.length ? warp[0].sec + (beat - warp[0].beat) * 0.5 : beat * 0.5;
  let i = 0;
  while (i + 2 < warp.length && beat > warp[i + 1].beat) i++;
  const a = warp[i], b = warp[i + 1];
  return a.sec + (beat - a.beat) * (b.sec - a.sec) / (b.beat - a.beat);
}

/**
 * One clip's pieces over arrangement beats [x0, x1] (inside the clip): cut where its loop wraps, at its warp markers
 * and where the tempo changes (a beat at a time through a ramp), each piece straight in the song's seconds.
 */
export function clipSegments(clip: AlsAudioClip, clock: AlsClock, x0: number, x1: number, songStartSec: number, rampBeats: [number, number][]): MixSegment[] {
  const L = clip.le - clip.ls;
  // the clip's content position at an arrangement beat (beats for a warped clip): before any wrap, and the loop pass
  const pass = (b: number) => (clip.loop && L > 0 ? clip.sr + (b - clip.start) : (b - clip.start));
  const contentAt = (p: number) => (clip.loop && L > 0 ? (p < L ? clip.ls + p : clip.ls + ((p % L) + L) % L) : clip.ls + p);
  const cuts = new Set<number>([x0, x1]);
  if (clip.loop && L > 0 && clip.warped) {
    // where the content reaches the loop's end and wraps: p = L, 2L, … (beats)
    for (let k = Math.max(1, Math.ceil((pass(x0) - EPS) / L)); ; k++) {
      const b = clip.start + k * L - clip.sr;
      if (b >= x1 - EPS || k > 100000) break;
      if (b > x0 + EPS) cuts.add(b);
    }
  } else if (clip.loop && L > 0) {
    // an unwarped clip's loop is in its file's seconds: it wraps every L seconds of the song, wherever that falls in beats
    const s0 = clock.sec(clip.start);
    const tx0 = clock.sec(x0) - s0;
    for (let k = Math.max(1, Math.ceil((clip.sr + tx0 - 1e-9) / L)); k < 100000; k++) {
      const b = clock.beat(s0 + k * L - clip.sr);
      if (b >= x1 - EPS) break;
      if (b > x0 + EPS) cuts.add(b);
    }
  }
  if (clip.warped) {
    // a warp marker inside the stretch, in each loop pass it falls in
    for (const w of clip.warp) {
      if (clip.loop && L > 0) {
        if (w.beat < clip.ls - EPS || w.beat > clip.le + EPS) continue;
        const q = w.beat - clip.ls;
        for (let k = 0; k < 100000; k++) {
          const p = k === 0 ? q : q + k * L;
          if (k === 0 && p < clip.sr - EPS) continue;
          const b = clip.start + p - clip.sr;
          if (b >= x1 - EPS) break;
          if (b > x0 + EPS) cuts.add(b);
        }
      } else {
        const b = clip.start + (w.beat - clip.ls);
        if (b > x0 + EPS && b < x1 - EPS) cuts.add(b);
      }
    }
    // the tempo: every beat it changes at (a jump too), and a beat at a time through a ramp — the song's seconds are
    // straight within each piece
    for (const b of clock.breaks) if (b > x0 + EPS && b < x1 - EPS) cuts.add(b);
    for (const [ra, rb] of rampBeats) {
      if (rb <= x0 || ra >= x1) continue;
      for (let b = Math.ceil(Math.max(ra, x0) + EPS); b < Math.min(rb, x1) - EPS; b++) cuts.add(b);
    }
  }
  const marks = [...cuts].sort((a, b) => a - b);
  const segs: MixSegment[] = [];
  const clipStartSec = clock.sec(clip.start);
  for (let i = 0; i + 1 < marks.length; i++) {
    const a = marks[i], b = marks[i + 1];
    if (b - a < 1e-7) continue;
    const outStart = clock.sec(a) - songStartSec, outEnd = clock.sec(b) - songStartSec;
    if (!(outEnd > outStart)) continue;
    let srcStart: number, srcEnd: number;
    if (clip.warped) {
      // the piece's content, straight from its start: the loop pass it is in read at its middle (a piece never spans a
      // wrap), so a start a hair off the wrap is still that pass's
      const pa = pass(a);
      const k = clip.loop && L > 0 ? Math.max(0, Math.floor(pass((a + b) / 2) / L)) : 0;
      const ca = clip.loop && L > 0 ? (k === 0 && pa < L ? clip.ls + pa : clip.ls + (pa - k * L)) : contentAt(pa);
      srcStart = warpSec(clip.warp, ca);
      srcEnd = warpSec(clip.warp, ca + (b - a));
    } else {
      // unwarped: the clip's content is the file's seconds, played at its own speed from where the arrangement is (its
      // loop in seconds: the pass read at the piece's middle, as for a warped clip)
      const ta = clock.sec(a) - clipStartSec, tb = clock.sec(b) - clipStartSec;
      const pa = clip.loop && L > 0 ? clip.sr + ta : ta;
      const k = clip.loop && L > 0 ? Math.max(0, Math.floor((clip.sr + (ta + tb) / 2) / L)) : 0;
      const ca = clip.loop && L > 0 ? (k === 0 && pa < L ? clip.ls + pa : clip.ls + (pa - k * L)) : clip.ls + pa;
      srcStart = ca;
      srcEnd = ca + (tb - ta);
    }
    const rate = (srcEnd - srcStart) / (outEnd - outStart);
    if (!(rate > 0) || !Number.isFinite(rate)) continue;
    const last = segs[segs.length - 1];
    // one piece where the next carries straight on (the same rate, the file where the last one left it)
    if (last && Math.abs(last.outEnd - outStart) < 1e-7 && Math.abs(last.rate - rate) < 1e-9 && Math.abs(last.srcStart + (last.outEnd - last.outStart) * last.rate - srcStart) < 1e-6) last.outEnd = outEnd;
    else segs.push({ outStart, outEnd, srcStart, rate });
  }
  return segs;
}

/**
 * A song's mix from the set: the stretch [startBeat, endBeat] of every audio track heard (`'main'`: Live's main output;
 * else one track's id, alone), as sources for renderLiveMix.
 */
export function planSongMix(set: AlsSet, startBeat: number, endBeat: number, source: MixSource_ = 'main', clock: AlsClock = alsClock(set.tempo)): MixPlan {
  const startSec = clock.sec(startBeat);
  const duration = clock.sec(endBeat) - startSec;
  const plan: MixPlan = { duration, sources: [], tracks: [], clips: 0, silent: [], notes: [], lastBeat: null };
  const ramps = clock.ramps;
  let unwarped = 0, untimed = 0;
  // Live soloed something when the set was saved: its main output plays the soloed tracks (and what is in a soloed group)
  const anySolo = source === 'main' && set.tracks.some((x) => x.mixer.solo);
  // where a clip plays in the stretch, for where its music ends — the clips the render leaves out too [0.56.0]
  const playsUntil = (c: { start: number; end: number }, on: [number, number][]) => {
    for (const [a, b] of on) {
      const x0 = Math.max(a, c.start, startBeat), x1 = Math.min(b, c.end, endBeat);
      if (x1 - x0 > EPS && (plan.lastBeat == null || x1 > plan.lastBeat)) plan.lastBeat = x1;
    }
  };
  for (const t of set.tracks) {
    if (t.kind === 'midi' && source === 'main') {
      // a MIDI track's notes play its instrument into the main output: not rendered, but where the set's music is
      const playing = t.midiClips.filter((c) => !c.disabled && c.end > startBeat + EPS && c.start < endBeat - EPS && c.notes.some((n) => n.beat < endBeat - EPS && n.beat + n.dur > startBeat + EPS));
      if (playing.length && !mainRouteBlock(set, t) && !(anySolo && !chain(set, t).some((x) => x.mixer.solo))) {
        const on = onIntervals(set, t, startBeat, endBeat);
        for (const c of playing) playsUntil(c, on);
      }
      continue;
    }
    if (t.kind !== 'audio') continue;
    if (source !== 'main' && t.id !== source) continue;
    const inStretch = t.audioClips.filter((c) => !c.disabled && c.end > startBeat + EPS && c.start < endBeat - EPS);
    if (!inStretch.length) continue;
    const block = source === 'main' ? mainRouteBlock(set, t) : null;
    if (block) { plan.silent.push({ track: t.name, why: block }); continue; }
    if (anySolo && !chain(set, t).some((x) => x.mixer.solo)) { plan.silent.push({ track: t.name, why: 'another track is soloed in the set' }); continue; }
    const on = source === 'main' ? onIntervals(set, t, startBeat, endBeat) : [[startBeat, endBeat] as [number, number]];
    if (!on.length) { plan.silent.push({ track: t.name, why: 'it is off (Track On) all through the song' }); continue; }
    const groups = chain(set, t);
    const vol = source === 'main' ? groups.reduce((g, x) => g * (Number.isFinite(x.mixer.volume) ? x.mixer.volume : 1), 1) : 1;
    const pan = Math.max(-1, Math.min(1, t.mixer.pan || 0));
    let heard = false;
    for (const c of inStretch) {
      // a warped clip with one warp marker has no tempo of its own in the set (Live's is the sample's): not guessed
      if (c.warped && c.warp.length < 2) { untimed++; playsUntil(c, on); continue; }
      const segs: MixSegment[] = [];
      for (const [a, b] of on) {
        const x0 = Math.max(a, c.start, startBeat), x1 = Math.min(b, c.end, endBeat);
        if (x1 - x0 > EPS) segs.push(...clipSegments(c, clock, x0, x1, startSec, ramps));
      }
      if (!segs.length) continue;
      playsUntil(c, on);
      const g = vol * (Number.isFinite(c.gain) ? c.gain : 1);
      plan.sources.push({ rel: c.rel, abs: c.file, track: t.name, gainL: g * Math.min(1, 1 - pan), gainR: g * Math.min(1, 1 + pan), segments: segs });
      plan.clips++;
      heard = true;
      if (!c.warped) unwarped++;
    }
    if (heard) plan.tracks.push(t.name);
  }
  if (unwarped) plan.notes.push(`${unwarped} unwarped clip${unwarped === 1 ? ' plays' : 's play'} at ${unwarped === 1 ? 'its' : 'their'} file's own speed`);
  if (untimed) plan.notes.push(`${untimed} warped clip${untimed === 1 ? ' has' : 's have'} one warp marker, so no tempo of ${untimed === 1 ? 'its' : 'their'} own in the set — left out of the mix`);
  if (anySolo) plan.notes.push('a track is soloed in the set — the mix is what Live\'s main output plays: the soloed tracks');
  const midi = set.tracks.filter((t) => t.kind === 'midi' && t.midiClips.some((c) => !c.disabled && c.end > startBeat && c.start < endBeat && c.notes.length)).length;
  if (source === 'main' && midi) plan.notes.push(`${midi} MIDI track${midi === 1 ? '' : 's'} with notes in the song — instruments are not rendered, so ${midi === 1 ? 'it is' : 'they are'} not in the mix`);
  return plan;
}

/**
 * [0.56.0] Where a stretch's music ends: the bar line at or after the last clip played in it (planSongMix's lastBeat,
 * `source` as it hears it) — null when nothing plays. Bars of the set's time signature, counted from the arrangement's
 * start; from the stretch's start when the set changes time signature (its first signature's bars stop meeting Live's).
 * A clip that ends within a thousandth of a beat past a bar line ends on it.
 */
export function musicEndBeat(set: AlsSet, startBeat: number, endBeat: number, source: MixSource_ = 'main', clock: AlsClock = alsClock(set.tempo)): number | null {
  const last = planSongMix(set, startBeat, endBeat, source, clock).lastBeat;
  if (last == null) return null;
  const bar = set.meter.num > 0 && set.meter.den > 0 ? set.meter.num * 4 / set.meter.den : 4;
  const from = set.meterChanges ? startBeat : 0;
  return from + Math.ceil((last - from - 1e-3) / bar) * bar;
}

/** a clip's file next to the set: the set's folder and the clip's relative path (Samples/Imported/…) */
export const nearSet = (setDir: string, rel: string, join: (...parts: string[]) => string): string => (rel ? join(setDir, ...rel.split(/[\\/]/).filter(Boolean)) : '');

/** the plan's sources with their files where they are: next to the set (its folder + the relative path), else as saved */
export function resolveSources(plan: MixPlan, setDir: string, exists: (path: string) => boolean, join: (...parts: string[]) => string): { sources: (MixSource & { path: string })[]; missing: string[] } {
  const sources: (MixSource & { path: string })[] = [];
  const missing = new Set<string>();
  const seen = new Map<string, string | null>();
  for (const s of plan.sources) {
    const key = `${s.rel}|${s.abs}`;
    let path = seen.get(key);
    if (path === undefined) {
      const near = nearSet(setDir, s.rel, join);
      path = near && exists(near) ? near : s.abs && exists(s.abs) ? s.abs : null;
      seen.set(key, path);
    }
    if (path) sources.push({ ...s, path }); else missing.add(s.rel || s.abs);
  }
  return { sources, missing: [...missing] };
}
