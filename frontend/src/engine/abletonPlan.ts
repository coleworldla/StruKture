/**
 * Ableton Live Sets [0.53.0] — what a song takes from a Live Set, planned without touching it. A song is one bounce of
 * a stretch of the set: its 0:00 is a locator (the one its name matches, or the one picked) and it runs on for the
 * song's own length. From that stretch it takes the set's tempo as its tempo map, the named clips of one track as its
 * sections, the other locators in it as cues, its TC offset (the LTC Live plays from the set's 0:00 plus the locator's
 * time), the MIDI tracks' notes as SIGNAL NOTES and the automation envelopes as KEYFRAMES lanes. Pure: the song's
 * length, cues, analysis and timing are handed in (engine/abletonImport.ts applies a plan).
 *
 * [0.56.0] A song cut elsewhere — a show MD's timecode file, cut at the MD's own cue a bar or two before the song's
 * locator, sometimes two songs in one file — starts at a beat of the set instead (AlsChoice.startBeat: a typed bar, or
 * where FIND IN SET heard it, engine/abletonFind.ts); the locators inside it are its cues as ever, and its sections can
 * come from the set-list songs already brought in from the set, laid on the set's timeline (sectionsFromSongs).
 */
import { alsClock, liveNoteName, type AlsClock, type AlsEnvelope, type AlsLocator, type AlsSet, type AlsTrack } from './ableton';
import { secondsToBeat, validateTempoMap, type TempoRange } from './tempoMap';
import type { Analysis, Section } from './analysis';
import type { Cue, CueOrigin, KfPoint } from './state';
import { cueOwnedByUser } from './cueOrigin';
import { planReaperImport } from './reaperPlan';
import type { ReaperFile } from './reaper';
import { planSongMix, type MixSource_ } from './abletonRender';
import { smpte, tcFps } from '@/time/smpte';

export type AlsPart = 'tempo' | 'sections' | 'cues' | 'tc' | 'notes' | 'automation';
export const ALS_PARTS: readonly AlsPart[] = ['tempo', 'sections', 'cues', 'tc', 'notes', 'automation'];
export const LIVE_LANE_PREFIX = 'LIVE·';
/** where Live's TC 12 (or any LTC track) starts, unless the user says otherwise */
export const DEFAULT_TC_START = '01:00:00:00';
/** a track with more keys than this in a song is one lane, not a lane a key */
export const LANE_PER_KEY_MAX = 12;
const MAX_RANGES = 512;

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---------- the song's locator ----------

/** words joining two titles in a set ("PAPER MOONS x HALE", "GLASS HARBOR & NIGHT SIGNAL") */
const JOINERS = new Set(['x', 'and', 'vs', 'ft', 'feat', 'with']);
/** a name as words: lower case, no extension or leading track number, punctuation as spaces, & as "and" */
export function nameWords(s: string): string[] {
  const base = s.replace(/\.[a-z0-9]{2,4}$/i, '').replace(/^\s*\d{1,3}\s*[-–—.)_]\s*/, '');
  return base.toLowerCase().replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
}

export interface LocatorMatch {
  locator: AlsLocator | null;
  /** 'name': the same words · 'words': every word of the locator is in the song's name */
  how: 'name' | 'words' | null;
  /** the locators that fit as well as the best one (more than one: the user picks) */
  tied: AlsLocator[];
}

/**
 * The locator a song's name names: the same words first ("Glass Harbor" ↔ "GLASS HARBOR"), else the locator whose words are
 * all in the song's name and has the most of them ("Mara Vell, Juno Hale - Paper Moons (Flip)" ↔ "PAPER MOONS x HALE", over "PAPER MOONS").
 * Two locators that fit as well (two "AUTOSTOP"s) leave the choice to the user.
 */
export function matchLocator(locators: readonly AlsLocator[], songName: string): LocatorMatch {
  const want = nameWords(songName);
  if (!want.length) return { locator: null, how: null, tied: [] };
  const key = (w: string[]) => w.join(' ');
  const same = locators.filter((l) => key(nameWords(l.name)) === key(want));
  if (same.length) return { locator: same.length === 1 ? same[0] : null, how: 'name', tied: same };
  const have = new Set(want);
  let best = 0;
  let tied: AlsLocator[] = [];
  for (const l of locators) {
    const w = nameWords(l.name).filter((x) => !JOINERS.has(x));
    if (!w.length || !w.every((x) => have.has(x))) continue;
    if (w.length > best) { best = w.length; tied = [l]; } else if (w.length === best) tied.push(l);
  }
  return { locator: tied.length === 1 ? tied[0] : null, how: tied.length ? 'words' : null, tied };
}

/** the locators in arrangement order (a set keeps them in the order they were made) */
export const locatorsInOrder = (set: Pick<AlsSet, 'locators'>): AlsLocator[] => [...set.locators].sort((a, b) => a.beat - b.beat);

// ---------- the stretch ----------

export interface AlsStretch {
  /** the locator the song starts at — null for a song cut elsewhere [0.56.0]: at a bar or beat of the set, or where FIND
   *  IN SET heard it (a show MD's timecode file, cut a bar or two before the song's locator) */
  locator: AlsLocator | null;
  /** how the start reads in the dialog and the LOG: the locator's name, or "bar 133.3.1 (2.40 s before SLOW STATIC)" */
  label: string;
  startBeat: number;
  /** seconds from the set's start to the song's 0:00 */
  startSec: number;
  endBeat: number;
  endSec: number;
  /** the first locator at or after the song's end (less a second: a bounce a little short still ends there) — the next
   *  song's, as far as the set says — and how far the set runs to it; locators inside the song are its cues */
  next: { name: string; sec: number; beat: number } | null;
}

function stretchFrom(set: AlsSet, clock: AlsClock, startBeat: number, dur: number, locator: AlsLocator | null, label: string): AlsStretch {
  const startSec = clock.sec(startBeat);
  const endSec = startSec + dur;
  const after = locatorsInOrder(set).find((l) => l.beat > startBeat + 1e-9 && clock.sec(l.beat) >= endSec - 1);
  return { locator, label, startBeat, startSec, endBeat: clock.beat(endSec), endSec, next: after ? { name: after.name, sec: clock.sec(after.beat) - startSec, beat: after.beat } : null };
}

export function songStretch(set: AlsSet, clock: AlsClock, locator: AlsLocator, dur: number): AlsStretch {
  return stretchFrom(set, clock, locator.beat, dur, locator, locator.name.trim() || `Locator ${locator.id}`);
}

/** [0.56.0] a song whose 0:00 is a beat of the set (arrangement beats) — the locator's stretch when a locator is there */
export function stretchAt(set: AlsSet, clock: AlsClock, startBeat: number, dur: number): AlsStretch {
  const on = set.locators.find((l) => Math.abs(l.beat - startBeat) < 1e-6);
  if (on) return songStretch(set, clock, on, dur);
  return stretchFrom(set, clock, startBeat, dur, null, startLabel(set, clock, startBeat));
}

// ---------- where a song sits in its set [0.56.0]: engine/abletonOrigin.ts ----------

export { originInSet, sanitizeAbletonOrigin, setSignature, tempoSignature, type AbletonOrigin } from './abletonOrigin';

// ---------- bars and beats of the set [0.56.0] ----------

/** a stretch of one time signature: from `beat`, its first bar's index (0-based), the beats a bar and a beat (quarters) */
interface BarSeg { beat: number; bar: number; barBeats: number; unit: number; num: number; den: number }

/**
 * The set's bars, as Live counts them: each time signature from where it starts (the set's own changes, else the one it
 * is in), bars counted on from the bars before it (a change inside a bar starts a new bar there).
 */
function barMap(set: Pick<AlsSet, 'meter' | 'meters'>): BarSeg[] {
  const ms = set.meters?.length ? set.meters : [{ beat: 0, num: set.meter.num, den: set.meter.den }];
  const out: BarSeg[] = [];
  for (const m of ms) {
    const unit = 4 / m.den, barBeats = m.num * unit;
    const p = out[out.length - 1];
    const bar = p ? p.bar + Math.ceil((m.beat - p.beat) / p.barBeats - 1e-6) : 0;
    out.push({ beat: p ? m.beat : 0, bar, barBeats, unit, num: m.num, den: m.den });
  }
  return out;
}

/** a sixteenth note, in quarter-note beats: Live's third field, whatever the time signature */
const SIXTEENTH = 0.25;

/**
 * A beat of the arrangement as Live's arrangement shows it: bar . beat . sixteenth, each counted from 1, bars of the
 * set's time signatures from the arrangement's start ("133.3.1"); off the sixteenths, the rest in beats ("133.3.1 +0.120").
 */
export function liveBarBeat(set: Pick<AlsSet, 'meter' | 'meters'>, beat: number): string {
  const b = Math.max(0, beat);
  const segs = barMap(set);
  let g = segs[0];
  for (const x of segs) if (x.beat <= b + 1e-6) g = x;
  const n = Math.floor((b - g.beat + 1e-6) / g.barBeats);
  const inBar = b - g.beat - n * g.barBeats;
  const k = Math.min(g.num - 1, Math.floor((inBar + 1e-6) / g.unit));
  const inBeat = inBar - k * g.unit;
  const s = Math.floor((inBeat + 1e-6) / SIXTEENTH);
  const rest = inBeat - s * SIXTEENTH;
  return `${g.bar + n + 1}.${k + 1}.${s + 1}${rest > 1e-3 ? ` +${rest.toFixed(3)}` : ''}`;
}

/** "bar 133.3.1 (2.40 s before SLOW STATIC)": the bar, and the locator it is nearest (the next one within a minute first) */
export function startLabel(set: AlsSet, clock: AlsClock, beat: number): string {
  const sec = clock.sec(beat);
  const locs = locatorsInOrder(set);
  const next = locs.find((l) => l.beat > beat + 1e-9 && clock.sec(l.beat) - sec <= 60);
  const prev = [...locs].reverse().find((l) => l.beat < beat - 1e-9);
  const rel = next ? ` (${(clock.sec(next.beat) - sec).toFixed(2)} s before ${next.name.trim() || `Locator ${next.id}`})`
    : prev ? ` (${(sec - clock.sec(prev.beat)).toFixed(2)} s after ${prev.name.trim() || `Locator ${prev.id}`})` : '';
  return `bar ${liveBarBeat(set, beat)}${rel}`;
}

/**
 * A start as typed [0.56.0]: Live's bar . beat . sixteenth ("133", "133.3", "133.3.1", a decimal last part), or the set's
 * time ("8:46.680", "1:04:36.4", "526.68 s"). The beat of the arrangement, or why it cannot be read.
 */
export function parseSetStart(set: AlsSet, clock: AlsClock, raw: string): { ok: true; beat: number } | { ok: false; why: string } {
  const s = String(raw ?? '').trim().replace(/^bar\s+/i, '');
  if (!s) return { ok: false, why: 'type a bar (133.3.1) or a time of the set (8:46.680)' };
  const time = /^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/.exec(s) ?? null;
  const secs = /^(\d+(?:\.\d+)?)\s*s$/i.exec(s);
  if (time || secs) {
    const sec = secs ? Number(secs[1]) : Number(time![1] ?? 0) * 3600 + Number(time![2]) * 60 + Number(time![3]);
    if (!Number.isFinite(sec) || sec < 0) return { ok: false, why: `"${raw}" is not a time of the set` };
    return { ok: true, beat: Number(clock.beat(sec).toFixed(6)) };
  }
  // bar . beat . sixteenth, whole numbers each ("133", "133.3", "133.3.1")
  const m = /^(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(s);
  if (!m) return { ok: false, why: `"${raw}" is not a bar — type bar . beat . sixteenth (133.3.1) or a time of the set (8:46.680)` };
  const bar = Number(m[1]), beatIn = m[2] != null ? Number(m[2]) : 1, six = m[3] != null ? Number(m[3]) : 1;
  if (bar < 1) return { ok: false, why: `"${raw}" is not a bar — bars count from 1` };
  // the time signature that bar is in
  const segs = barMap(set);
  let g = segs[0];
  for (const x of segs) if (x.bar <= bar - 1) g = x;
  const perBeat = Math.round(g.unit / SIXTEENTH);
  if (beatIn < 1 || beatIn > g.num || six < 1 || six > perBeat) return { ok: false, why: `"${raw}" is not in bar ${bar} — it is in ${g.num}/${g.den}: beats 1–${g.num}, sixteenths 1–${perBeat}` };
  return { ok: true, beat: g.beat + (bar - 1 - g.bar) * g.barBeats + (beatIn - 1) * g.unit + (six - 1) * SIXTEENTH };
}

/** [0.56.0] the arrangement's last second with something in it (a clip's end) */
export function setEndSec(set: AlsSet, clock: AlsClock): number {
  let b = 0;
  for (const t of set.tracks) for (const c of [...t.audioClips, ...t.midiClips]) if (!c.disabled && c.end > b) b = c.end;
  return clock.sec(b);
}

/**
 * [0.56.0] Where FIND IN SET listens for a song: around the locator its name matches (or `near`, the one picked) —
 * from the locator before it (a file cut at the MD's cue opens with the song before's tail, and two songs in one file
 * are named after either) to the song's length and half a minute past it; the whole set when no locator is known.
 */
export function findRegion(set: AlsSet, clock: AlsClock, o: { name: string; dur: number; near?: string | null }): { from: number; to: number; around: AlsLocator | null } {
  const end = setEndSec(set, clock);
  const loc = (o.near && set.locators.find((l) => l.id === o.near)) || matchLocator(set.locators, o.name).locator || null;
  const whole = { from: 0, to: Math.max(end, o.dur) + 5, around: null };
  if (!loc) return whole;
  const at = clock.sec(loc.beat);
  const prev = [...locatorsInOrder(set)].reverse().find((l) => l.beat < loc.beat - 1e-9);
  const from = Math.max(0, Math.min(at - 30, prev ? clock.sec(prev.beat) - 10 : at - 120));
  const to = Math.max(at + o.dur + 30, from + o.dur + 30);
  return { from, to, around: loc };
}

/**
 * [0.56.0] A found start on the set's beat: the nearest whole beat when it is within `tol` seconds (a show MD cuts a
 * timecode file on a beat), else the start as heard. `by`: how far it moved, seconds.
 */
export function snapToBeat(clock: AlsClock, sec: number, tol = 0.015): { beat: number; sec: number; snapped: boolean; by: number } {
  const b = clock.beat(sec);
  const nb = Math.round(b);
  const ns = clock.sec(nb);
  if (Math.abs(ns - sec) <= tol) return { beat: nb, sec: ns, snapped: true, by: ns - sec };
  return { beat: Number(b.toFixed(6)), sec, snapped: false, by: 0 };
}

/**
 * [0.56.0] A song as long as the set says: as long as the set runs to the next locator, or ending with the set's music
 * before it — from the end of the last clip played there (`source` as IMPORT A LIVE SET renders it, Live's main output
 * unless told) to the first locator at or after it: a bounce of the last song before a stop or a line check, or the
 * import's render of it. Within a second either way.
 */
export function lengthFits(set: AlsSet, clock: AlsClock, st: AlsStretch, dur: number, source: MixSource_ = 'main'): boolean {
  if (!st.next || Math.abs(st.next.sec - dur) <= 1) return true;
  const heard = planSongMix(set, st.startBeat, st.next.beat, source, clock).lastBeat;
  if (heard == null) return false;
  const after = locatorsInOrder(set).find((l) => l.beat > st.startBeat + 1e-9 && l.beat >= heard - 1e-6);
  const at = (beat: number) => clock.sec(beat) - st.startSec;
  return dur >= at(heard) - 1 && (!after || dur <= at(after.beat) + 1);
}

// ---------- tempo ----------

export interface AlsTempoPlan {
  map: TempoRange[] | null;
  /** why the set's tempo cannot be the song's (out of StruKture's range) */
  why: string | null;
  /** tempo ramps in the song, laid as steps of `stepBeats` beats */
  ramps: number;
  stepBeats: number;
  /** the tempo at the song's 0:00 */
  bpm: number;
  notes: string[];
}

/**
 * The set's tempo over the stretch as StruKture's tempo map: one range a steady tempo, a ramp as one range a beat (each
 * at the ramp's mean tempo over that beat, so every beat lands where Live plays it), each range's Beat 1 on Live's bar
 * lines (bars of the set's time signature from the arrangement's start). A song with more than 512 ranges lays its
 * ramps 2, 4 … beats a step.
 */
export function tempoForStretch(set: AlsSet, clock: AlsClock, st: AlsStretch, dur: number): AlsTempoPlan {
  const notes: string[] = [];
  const barBeats = set.meter.num * 4 / set.meter.den;
  const b0 = st.startBeat, bE = st.endBeat;
  // the tempo's own breakpoints inside the stretch cut it into steady stretches and ramps
  const cuts = [...new Set([b0, ...set.tempo.map((p) => p.beat).filter((b) => b > b0 + 1e-9 && b < bE - 1e-9), bE])].sort((a, b) => a - b);
  const rampAt = (x: number, y: number) => clock.ramps.some(([a, b]) => x >= a - 1e-9 && y <= b + 1e-9);
  const ramps = cuts.slice(1).filter((y, i) => rampAt(cuts[i], y) && Math.abs(clock.bpm(cuts[i] + 1e-9) - clock.bpm(y - 1e-9)) > 1e-6).length;
  const build = (step: number): { start: number; bpm: number; beat: number }[] => {
    const out: { start: number; bpm: number; beat: number }[] = [];
    for (let i = 0; i + 1 < cuts.length; i++) {
      const x = cuts[i], y = cuts[i + 1];
      const v0 = clock.bpm(x + 1e-9), v1 = clock.bpm(y - 1e-9);
      if (!rampAt(x, y) || Math.abs(v0 - v1) <= 1e-6) { out.push({ start: clock.sec(x) - st.startSec, bpm: v0, beat: x }); continue; }
      // a ramp: steps on Live's beat grid (whole `step`s of beats), part steps at either end
      const marks = [x];
      for (let b = Math.ceil((x + 1e-9) / step) * step; b < y - 1e-9; b += step) marks.push(b);
      marks.push(y);
      for (let k = 0; k + 1 < marks.length; k++) {
        const p = marks[k], q = marks[k + 1];
        const secs = clock.sec(q) - clock.sec(p);
        out.push({ start: clock.sec(p) - st.startSec, bpm: 60 * (q - p) / secs, beat: p });
      }
    }
    // one range for a run of one tempo; a step shorter than 0.01 s joins the range before it
    const merged: typeof out = [];
    for (const r of out) {
      const last = merged[merged.length - 1];
      if (last && (Math.abs(last.bpm - r.bpm) < 1e-6 || r.start - last.start < 0.01)) continue;
      if (r.start >= dur - 0.01 && merged.length) continue;
      merged.push(r);
    }
    if (merged.length) merged[0].start = 0;
    return merged;
  };
  let step = 1;
  let ranges = build(step);
  while (ranges.length > MAX_RANGES && step < 64) { step *= 2; ranges = build(step); }
  const bpm0 = ranges[0]?.bpm ?? clock.bpm(b0 + 1e-9);
  const out: AlsTempoPlan = { map: null, why: null, ramps, stepBeats: step, bpm: bpm0, notes };
  const off = ranges.find((r) => r.bpm < 30 || r.bpm > 300);
  if (off) { out.why = `the set's tempo is ${Number(off.bpm.toFixed(2))} BPM ${off.start > 0 ? `at ${off.start.toFixed(2)} s` : 'at its start'} — StruKture's tempo map takes 30–300 BPM`; return out; }
  if (ranges.length > MAX_RANGES) { out.why = `its tempo changes ${ranges.length} times in the song — StruKture's tempo map takes ${MAX_RANGES} ranges`; return out; }
  const map: TempoRange[] = ranges.map((r) => {
    // Beat 1: the bar line of the set at or before the range's first beat (bars from the arrangement's start)
    const bar = Math.floor((r.beat + 1e-6) / barBeats) * barBeats;
    return { start: Number(r.start.toFixed(6)), bpm: Number(r.bpm.toFixed(6)), anchor: Number((r.start + (bar - r.beat) * 60 / r.bpm).toFixed(6)) };
  });
  try { out.map = validateTempoMap(map, dur); } catch (e) { out.why = (e as Error).message; return out; }
  if (ramps) notes.push(`${plural(ramps, 'tempo ramp')} laid as a step ${step === 1 ? 'a beat' : `every ${step} beats`}, so ${step === 1 ? 'every beat lands' : 'the beats land'} where Live plays ${step === 1 ? 'it' : 'them'}`);
  if (set.meter.num !== 4 || set.meter.den !== 4) notes.push(`the set is in ${set.meter.num}/${set.meter.den} — StruKture's grid counts 4 beats a bar, so its bar lines are the set's only where they meet`);
  if (set.meterChanges) notes.push(`the set changes time signature ${plural(set.meterChanges, 'time')} — StruKture's grid keeps 4 beats a bar`);
  return out;
}

// ---------- sections ----------

/** the track a set's sections are on: a MIDI track named arrangement / sections / structure / parts / song parts */
export const SECTION_TRACK = /^\s*(arrangement|arrangement markers|arr|sections?|structure|song ?parts?|parts|form)\s*$/i;
export function sectionTrackOf(set: AlsSet): AlsTrack | null {
  return set.tracks.find((t) => t.kind === 'midi' && SECTION_TRACK.test(t.name) && t.midiClips.some((c) => !c.disabled && c.name.trim())) ?? null;
}

export interface AlsSectionPlan {
  sections: Section[] | null;
  /** the named clips in the song, after back-to-back clips of one name became one */
  regions: number;
  joined: number;
  gaps: number;
  overlapped: number;
  why: string | null;
  /** [0.56.0] sections carried from set-list songs: which songs gave how many */
  from?: { name: string; count: number }[];
}

/**
 * The named clips of one track over the stretch as the song's sections: clips of one name back to back are one section
 * ("Chorus 3" six times over is one Chorus 3), the stretch between them GAP (as the REAPER import fills it).
 */
export function sectionsForStretch(track: AlsTrack | null, clock: AlsClock, st: AlsStretch, o: { dur: number; A: Analysis | null; cues: Cue[]; sectionsEdited: boolean }): AlsSectionPlan {
  const none = (why: string): AlsSectionPlan => ({ sections: null, regions: 0, joined: 0, gaps: 0, overlapped: 0, why });
  if (!track) return none('the set has no sections track (a MIDI track named arrangement, sections or structure) — pick one');
  const clips = track.midiClips.filter((c) => !c.disabled && c.name.trim() && c.end > st.startBeat + 1e-6 && c.start < st.endBeat - 1e-6).sort((a, b) => a.start - b.start);
  if (!clips.length) return none(`no named clip of ${track.name} plays in the song`);
  const joinedList: { name: string; start: number; end: number }[] = [];
  let joined = 0;
  for (const c of clips) {
    const last = joinedList[joinedList.length - 1];
    if (last && last.name.trim().toLowerCase() === c.name.trim().toLowerCase() && Math.abs(c.start - last.end) < 0.01) { last.end = Math.max(last.end, c.end); joined++; continue; }
    joinedList.push({ name: c.name.trim(), start: c.start, end: c.end });
  }
  const file: ReaperFile = {
    format: 'mid', markers: [], items: [], timing: 'the set\'s tempo', songTime: true, notes: [],
    regions: joinedList.map((r) => ({ name: r.name, start: clock.sec(r.start) - st.startSec, end: clock.sec(r.end) - st.startSec })),
  };
  const plan = planReaperImport({ cues: o.cues, file, map: (p) => p, dur: o.dur, A: o.A, sectionsEdited: o.sectionsEdited, newId: () => '', regionsWhy: 'it is not analysed yet — load it, then import again' });
  return { sections: plan.sections, regions: joinedList.length, joined, gaps: plan.gaps, overlapped: plan.overlapped, why: plan.regionsLeft };
}

/** [0.56.0] the named clips of the sections track that play in the stretch */
export function clipsInStretch(track: AlsTrack | null, st: Pick<AlsStretch, 'startBeat' | 'endBeat'>): number {
  return track ? track.midiClips.filter((c) => !c.disabled && c.name.trim() && c.end > st.startBeat + 1e-6 && c.start < st.endBeat - 1e-6).length : 0;
}

/**
 * [0.56.0] Where a song's sections come from unless told otherwise: the set's own section clips when it has any in the
 * stretch, else the sections of set-list songs from the set that cover it, else the clips (which say there are none).
 */
export function defaultSectionsFrom(track: AlsTrack | null, st: AlsStretch, sources: readonly SectionSource[], songId?: string): 'clips' | 'songs' {
  if (clipsInStretch(track, st)) return 'clips';
  const lo = st.startSec, hi = st.endSec;
  return sources.some((s) => s.songId !== songId && s.sections.length && s.startSec < hi - 0.05 && s.startSec + s.dur > lo + 0.05) ? 'songs' : 'clips';
}

/** [0.56.0] a set-list song brought in from the same set: where it sits in the set, and its sections */
export interface SectionSource {
  songId: string;
  name: string;
  /** seconds from the set's start to the song's 0:00 */
  startSec: number;
  dur: number;
  /** it starts at a locator — one of the set's own songs (its sections win where a song cut elsewhere covers the same time) */
  atLocator: boolean;
  sections: readonly Section[];
}

/**
 * [0.56.0] The sections of set-list songs from the same set, laid on the set's timeline and cut to the stretch — names
 * and colours as they are. Where two songs cover the same time, a song that starts at a locator wins over one cut
 * elsewhere, and among those, the one that started last (the song that is playing there). The holes between them GAP,
 * as the REAPER import fills them.
 */
export function sectionsFromSongs(sources: readonly SectionSource[], st: AlsStretch, o: { dur: number; A: Analysis | null; cues: Cue[]; sectionsEdited: boolean; songId?: string }): AlsSectionPlan {
  const order = sources.filter((s) => s.songId !== o.songId && s.sections.length && s.dur > 0)
    .sort((a, b) => Number(b.atLocator) - Number(a.atLocator) || b.startSec - a.startSec);
  const claimed: [number, number][] = [];
  const regions: { name: string; start: number; end: number; color?: string; at: number }[] = [];
  const from = new Map<string, number>();
  const lo = st.startSec, hi = st.startSec + o.dur;
  for (const src of order) {
    const a = Math.max(lo, src.startSec), b = Math.min(hi, src.startSec + src.dur);
    if (!(b - a > 0.05)) continue;
    let n = 0;
    for (const sec of src.sections) {
      let parts: [number, number][] = [[Math.max(a, src.startSec + sec.start), Math.min(b, src.startSec + Math.min(sec.end, src.dur))]];
      for (const [p, q] of claimed) parts = parts.flatMap(([x, y]): [number, number][] => (q <= x || p >= y ? [[x, y]] : ([[x, p], [q, y]] as [number, number][]).filter(([u, v]) => v - u > 0.05)));
      for (const [x, y] of parts) if (y - x > 0.05) { regions.push({ name: sec.name, start: x - lo, end: y - lo, color: sec.color, at: x }); n++; }
    }
    claimed.push([a, b]);
    if (n) from.set(src.name, (from.get(src.name) ?? 0) + n);
  }
  const none: AlsSectionPlan = { sections: null, regions: 0, joined: 0, gaps: 0, overlapped: 0, why: sources.some((s) => s.songId !== o.songId) ? 'no set-list song from this set covers the song\'s stretch of the set' : 'no set-list song came from this set yet (import its songs first)', from: [] };
  if (!regions.length) return none;
  regions.sort((x, y) => x.start - y.start);
  const file: ReaperFile = { format: 'csv', markers: [], items: [], timing: 'the set\'s time', songTime: true, notes: [], regions: regions.map((r) => ({ name: r.name, start: r.start, end: r.end, ...(r.color && { color: r.color }) })) };
  const plan = planReaperImport({ cues: o.cues, file, map: (p) => p, dur: o.dur, A: o.A, sectionsEdited: o.sectionsEdited, newId: () => '', regionsWhy: 'it is not analysed yet — load it, then import again' });
  return { sections: plan.sections, regions: regions.length, joined: 0, gaps: plan.gaps, overlapped: plan.overlapped, why: plan.regionsLeft, from: [...from].map(([name, count]) => ({ name, count })) };
}

// ---------- cues ----------

export interface AlsCuePlan {
  cues: Cue[];
  added: number; updated: number; unchanged: number; removed: number; keptUser: number; alreadyHere: number;
  removedIds: string[];
  firstChangedId: string | null;
  marks: { name: string; songSec: number; action: 'new' | 'updated' | 'same' | 'already here' }[];
}

const cueKey = (l: AlsLocator) => `loc:${l.id}`;

/**
 * The locators inside the stretch (after the song's own, before its end) as cues. A locator is paired with the cue an
 * earlier import made of it by its id in the set and updated in place: its time when Live moved the locator (a nudge in
 * StruKture stays otherwise), its name when the user has not renamed it; its id, department and notes always stay.
 * Cues from the set that it no longer has in the song go, unless the user gave them something of their own. A locator
 * that is already one of the song's own cues (same name within 2 ms) is not added twice.
 */
export function cuesForStretch(set: AlsSet, clock: AlsClock, st: AlsStretch, o: { dur: number; cues: Cue[]; newId: () => string }): AlsCuePlan {
  const inside = locatorsInOrder(set)
    .filter((l) => l.id !== st.locator?.id && l.beat > st.startBeat + 1e-9)
    .map((l) => ({ l, t: clock.sec(l.beat) - st.startSec }))
    .filter((x) => x.t > 0.0005 && x.t < o.dur - 0.05);
  const plan: AlsCuePlan = { cues: o.cues, added: 0, updated: 0, unchanged: 0, removed: 0, keptUser: 0, alreadyHere: 0, removedIds: [], firstChangedId: null, marks: [] };
  const ours = o.cues.filter((c) => c.src?.kind === 'ableton');
  const used = new Set<string>();
  const replaced = new Map<string, Cue>();
  const added: Cue[] = [];
  const changed: { id: string; t: number }[] = [];
  for (const { l, t } of inside) {
    const key = cueKey(l);
    const ms = Math.round(t * 1000);
    const name = l.name.trim() || `Locator ${l.id}`;
    const old = ours.find((c) => c.src!.key === key && !used.has(c.id));
    if (old) {
      used.add(old.id);
      const s = old.src!;
      const moved = s.ms == null || Math.abs(s.ms - ms) > 1;
      const nt = moved ? t : old.t;
      const userNamed = s.name != null && old.name !== s.name;
      const nn = userNamed ? old.name : name;
      const src: CueOrigin = { kind: 'ableton', key, ms, name, dept: s.dept ?? old.dept };
      const same = nt === old.t && nn === old.name && s.ms === ms && s.name === name;
      if (same) { plan.unchanged++; plan.marks.push({ name, songSec: r3(old.t), action: 'same' }); continue; }
      const cue: Cue = { ...old, t: nt, name: nn, src };
      replaced.set(old.id, cue);
      if (nt !== old.t || nn !== old.name) { plan.updated++; changed.push({ id: cue.id, t: nt }); plan.marks.push({ name, songSec: r3(nt), action: 'updated' }); }
      else { plan.unchanged++; plan.marks.push({ name, songSec: r3(nt), action: 'same' }); }
      continue;
    }
    if (o.cues.some((c) => c.src?.kind !== 'ableton' && c.name.trim().toLowerCase() === name.toLowerCase() && Math.abs(c.t - t) <= 0.002)) {
      plan.alreadyHere++; plan.marks.push({ name, songSec: r3(t), action: 'already here' }); continue;
    }
    const cue: Cue = { id: o.newId(), t, name, dept: 'general', notes: '', src: { kind: 'ableton', key, ms, name, dept: 'general' } };
    added.push(cue);
    changed.push({ id: cue.id, t });
    plan.added++;
    plan.marks.push({ name, songSec: r3(t), action: 'new' });
  }
  const gone = new Set<string>();
  for (const c of ours) {
    if (used.has(c.id)) continue;
    if (cueOwnedByUser(c)) plan.keptUser++;
    else { gone.add(c.id); plan.removedIds.push(c.id); }
  }
  plan.removed = gone.size;
  const next = [...o.cues.filter((c) => !gone.has(c.id)).map((c) => replaced.get(c.id) ?? c), ...added];
  plan.cues = next.map((c, i) => ({ c, i })).sort((a, b) => a.c.t - b.c.t || a.i - b.i).map((x) => x.c);
  plan.firstChangedId = changed.sort((a, b) => a.t - b.t)[0]?.id ?? null;
  return plan;
}

// ---------- TC offset ----------

/** the TC Live's LTC reads at the song's 0:00: the LTC's start at the set's 0:00 plus the locator's time */
export function tcOffsetFor(startSec: number, tcStart: string, fps: string | undefined): string {
  return smpte(startSec, tcFps(fps).sel, tcStart);
}

// ---------- notes ----------

export interface Timing { beatDur: number; tempoMap?: TempoRange[] }

export interface AlsNoteLane {
  name: string;
  /** the Live track it came from */
  track: string;
  key: number | null;
  /** song beats; `full` is the note's own length (apply fits it before the next note) */
  notes: { start: number; full: number; label: string; velocity: number }[];
}

/**
 * The chosen MIDI tracks' notes in the stretch as SIGNAL NOTES lanes (`LIVE·<track>·<note>`, one lane a key; a track
 * with more than 12 keys in the song is one lane, `LIVE·<track>`), in song beats on `timing` — the tempo map the song
 * has once the import is done. Live's note names (C3 = 60).
 */
export function notesForStretch(set: AlsSet, clock: AlsClock, st: AlsStretch, o: { dur: number; trackIds: readonly string[]; timing: Timing }): AlsNoteLane[] {
  const lanes: AlsNoteLane[] = [];
  const beat = (sec: number) => secondsToBeat(o.timing, clamp(sec, 0, o.dur));
  for (const id of o.trackIds) {
    const t = set.tracks.find((x) => x.id === id);
    if (!t) continue;
    const notes = t.midiClips.filter((c) => !c.disabled).flatMap((c) => c.notes).filter((n) => n.beat >= st.startBeat - 1e-9 && n.beat < st.endBeat - 1e-9);
    if (!notes.length) continue;
    const keys = [...new Set(notes.map((n) => n.key))].sort((a, b) => a - b);
    const perKey = keys.length <= LANE_PER_KEY_MAX;
    const groups = perKey ? keys.map((k) => ({ key: k as number | null, list: notes.filter((n) => n.key === k) })) : [{ key: null, list: notes }];
    for (const g of groups) {
      const name = `${LIVE_LANE_PREFIX}${t.name}${g.key != null ? `·${liveNoteName(g.key)}` : ''}`;
      lanes.push({
        name, track: t.name, key: g.key,
        notes: g.list.map((n) => {
          const s = clock.sec(n.beat) - st.startSec;
          const e = Math.min(o.dur, clock.sec(n.beat + n.dur) - st.startSec);
          const start = beat(s);
          return { start: r3(start), full: Math.max(1 / 64, beat(e) - start), label: liveNoteName(n.key), velocity: Math.round(clamp(n.vel, 1, 127) / 127 * 100) / 100 };
        }).sort((a, b) => a.start - b.start),
      });
    }
  }
  return lanes;
}

// ---------- automation ----------

export interface AlsAutoLane {
  name: string;
  /** `<track id>:<target id>` — the lane an import made of this envelope, found again by it */
  fromLive: string;
  track: string;
  param: string;
  keys: KfPoint[];
}

/** an envelope's value at a beat: the last event at or before it, in a straight line to the next for a float */
function valueAt(e: AlsEnvelope, beat: number): number {
  const ev = e.events;
  let i = -1;
  for (let k = 0; k < ev.length; k++) if (ev[k].beat <= beat + 1e-9) i = k; else break;
  if (i < 0) return ev[0]?.value ?? e.param?.manual ?? 0;
  const a = ev[i], b = ev[i + 1];
  if (!b || e.param?.kind !== 'float' || !(b.beat > a.beat)) return a.value;
  return a.value + (b.value - a.value) * (beat - a.beat) / (b.beat - a.beat);
}

/**
 * The chosen tracks' automation over the stretch as KEYFRAMES lanes (`LIVE·<track>·<device> <parameter>`), the value
 * scaled from the parameter's range to 0–1 (an on / off parameter 0 or 1, stepped), in song beats on `timing`: a key at
 * the song's 0:00 and at its end with the value there, every breakpoint between; a jump (two breakpoints at one beat)
 * two keys on one beat. An envelope that holds one value all through the song is left out (`flat`).
 */
export function automationForStretch(set: AlsSet, clock: AlsClock, st: AlsStretch, o: { dur: number; trackIds: readonly string[]; timing: Timing }): { lanes: AlsAutoLane[]; flat: number } {
  const lanes: AlsAutoLane[] = [];
  let flat = 0;
  const beat = (b: number) => r3(secondsToBeat(o.timing, clamp(clock.sec(b) - st.startSec, 0, o.dur)));
  const all = [...set.tracks, set.main];
  const taken = new Map<string, number>();
  for (const id of o.trackIds) {
    const t = all.find((x) => x.id === id);
    if (!t) continue;
    for (const e of t.envelopes) {
      const p = e.param;
      if (!p || !e.events.length) continue;
      const span = p.max - p.min;
      const norm = (v: number) => (p.kind === 'bool' ? (v ? 1 : 0) : span > 0 ? clamp((v - p.min) / span, 0, 1) : 0);
      const mode = p.kind === 'float' ? 'linear' : 'stepped';
      const inner = e.events.filter((x) => x.beat > st.startBeat + 1e-9 && x.beat < st.endBeat - 1e-9);
      const pts: { b: number; v: number }[] = [{ b: st.startBeat, v: valueAt(e, st.startBeat) }, ...inner.map((x) => ({ b: x.beat, v: x.value })), { b: st.endBeat, v: valueAt(e, st.endBeat) }];
      if (pts.every((x) => Math.abs(norm(x.v) - norm(pts[0].v)) < 1e-6)) { flat++; continue; }
      const keys: KfPoint[] = [];
      for (const x of pts) {
        const k: KfPoint = [beat(x.b), r3(norm(x.v)), mode];
        const last = keys[keys.length - 1], before = keys[keys.length - 2];
        // a third key on one beat: a stack keeps its first and last
        if (last && before && Math.abs(last[0] - k[0]) < 1e-6 && Math.abs(before[0] - k[0]) < 1e-6) { keys[keys.length - 1] = k; continue; }
        // a key on the beat and value of the one before says nothing more
        if (last && Math.abs(last[0] - k[0]) < 1e-6 && Math.abs(last[1] - k[1]) < 1e-6) continue;
        keys.push(k);
      }
      const base = `${LIVE_LANE_PREFIX}${t.kind === 'main' ? 'Main' : t.name}·${p.device ? `${p.device} ` : ''}${p.name}`;
      const n = (taken.get(base) ?? 0) + 1;
      taken.set(base, n);
      lanes.push({ name: n === 1 ? base : `${base} ${n}`, fromLive: `${t.id}:${e.target}`, track: t.kind === 'main' ? 'Main' : t.name, param: `${p.device ? `${p.device} · ` : ''}${p.name}`, keys });
    }
  }
  return { lanes, flat };
}

// ---------- the whole plan ----------

export interface AlsChoice {
  locatorId: string;
  /** [0.56.0] the song's 0:00 at this beat of the set (arrangement beats) — a song cut elsewhere than a locator (a typed
   *  bar, or where FIND IN SET heard it); absent or null: the locator */
  startBeat?: number | null;
  parts: readonly AlsPart[];
  tcStart: string;
  sectionsTrackId: string | null;
  /** [0.56.0] where the sections come from: 'clips' (the sections track's named clips, the default) or 'songs' (the
   *  sections of set-list songs from this set, by set time) */
  sectionsFrom?: 'clips' | 'songs';
  noteTrackIds: readonly string[];
  autoTrackIds: readonly string[];
  /** [0.56.0] the song is IMPORT A LIVE SET's render of the stretch from this audio ('main': Live's main output; else
   *  one track's id) — where the set's music ends, for the check on the song's length (default 'main') */
  audio?: MixSource_;
}

export interface AlsSongInput {
  dur: number;
  fps: string | undefined;
  A: Analysis | null;
  cues: Cue[];
  sectionsEdited: boolean;
  /** the song's timing now (the notes and keys a song without the set's tempo are placed on) */
  timing: Timing;
  newId: () => string;
  /** [0.56.0] the set-list songs from this set, for SECTIONS from set-list songs */
  sectionSources?: readonly SectionSource[];
  songId?: string;
}

/** [0.56.0] the song's stretch for a choice: from its start beat, else its locator (throws when it has neither) */
export function stretchFor(set: AlsSet, clock: AlsClock, choice: Pick<AlsChoice, 'locatorId' | 'startBeat'>, dur: number): AlsStretch {
  if (choice.startBeat != null) {
    if (!Number.isFinite(choice.startBeat) || choice.startBeat < -1e-6) throw new Error(`the start must be a beat of the set at or after its 0:00 — ${choice.startBeat} is not`);
    return stretchAt(set, clock, Math.max(0, choice.startBeat), dur);
  }
  const loc = set.locators.find((l) => l.id === choice.locatorId);
  if (!loc) throw new Error(choice.locatorId ? `the set has no locator "${choice.locatorId}"` : 'no start is chosen — pick the locator the song starts at, type a bar, or FIND IN SET');
  return songStretch(set, clock, loc, dur);
}

export interface AlsPlan {
  stretch: AlsStretch;
  tempo: AlsTempoPlan | null;
  sections: AlsSectionPlan | null;
  cues: AlsCuePlan | null;
  tcOffset: string | null;
  notes: AlsNoteLane[] | null;
  automation: { lanes: AlsAutoLane[]; flat: number } | null;
  notesOut: string[];
}

/** every part the choice asks for, planned on the song (nothing changed) */
export function planAbletonImport(set: AlsSet, choice: AlsChoice, song: AlsSongInput): AlsPlan {
  const clock = alsClock(set.tempo);
  const st = stretchFor(set, clock, choice, song.dur);
  const want = (p: AlsPart) => choice.parts.includes(p);
  const tempo = want('tempo') ? tempoForStretch(set, clock, st, song.dur) : null;
  // the notes and keys go on the tempo map the song has once the import is done
  const timing: Timing = tempo?.map ? { beatDur: 60 / tempo.map[0].bpm, tempoMap: tempo.map } : song.timing;
  const notesOut = [...set.notes, ...(tempo?.notes ?? [])];
  // (a song started at a bar or where it was heard is cut where its MD cut it: its end is no locator's)
  if (choice.startBeat == null && st.locator && st.next && !lengthFits(set, clock, st, song.dur, choice.audio)) notesOut.push(`the song is ${song.dur.toFixed(2)} s long, and the set runs ${st.next.sec.toFixed(2)} s from ${st.locator.name} to ${st.next.name} — check that the bounce starts at ${st.locator.name}`);
  const secIn = { dur: song.dur, A: song.A, cues: song.cues, sectionsEdited: song.sectionsEdited };
  return {
    stretch: st,
    tempo,
    sections: want('sections') ? (choice.sectionsFrom === 'songs' ? sectionsFromSongs(song.sectionSources ?? [], st, { ...secIn, songId: song.songId }) : sectionsForStretch(set.tracks.find((t) => t.id === choice.sectionsTrackId) ?? null, clock, st, secIn)) : null,
    cues: want('cues') ? cuesForStretch(set, clock, st, { dur: song.dur, cues: song.cues, newId: song.newId }) : null,
    tcOffset: want('tc') ? tcOffsetFor(st.startSec, choice.tcStart, song.fps) : null,
    notes: want('notes') ? notesForStretch(set, clock, st, { dur: song.dur, trackIds: choice.noteTrackIds, timing }) : null,
    automation: want('automation') ? automationForStretch(set, clock, st, { dur: song.dur, trackIds: choice.autoTrackIds, timing }) : null,
    notesOut,
  };
}

/** what each track has in the stretch: MIDI notes, named clips, automation that changes (for the dialog and get_ableton_set) */
export function tracksInStretch(set: AlsSet, st: AlsStretch): { id: string; name: string; kind: string; notes: number; namedClips: number; envelopes: number }[] {
  const clock = alsClock(set.tempo);
  const probe = automationForStretch(set, clock, st, { dur: st.endSec - st.startSec, trackIds: [...set.tracks, set.main].map((t) => t.id), timing: { beatDur: 0.5 } });
  const envBy = new Map<string, number>();
  for (const l of probe.lanes) { const id = l.fromLive.split(':')[0]; envBy.set(id, (envBy.get(id) ?? 0) + 1); }
  return [...set.tracks, set.main].map((t) => {
    const clips = t.midiClips.filter((c) => !c.disabled && c.end > st.startBeat + 1e-6 && c.start < st.endBeat - 1e-6);
    return {
      id: t.id, name: t.kind === 'main' ? 'Main' : t.name, kind: t.kind,
      notes: clips.flatMap((c) => c.notes).filter((n) => n.beat >= st.startBeat - 1e-9 && n.beat < st.endBeat - 1e-9).length,
      namedClips: clips.filter((c) => c.name.trim()).length,
      envelopes: envBy.get(t.id) ?? 0,
    };
  }).filter((t) => t.notes || t.namedClips || t.envelopes);
}
