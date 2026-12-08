/**
 * REAPER round trip [0.40.0] — what a REAPER file does to a song, planned without touching it: its markers paired with
 * the song's cues (an import again updates them in place), its regions turned into the song's sections, the song time
 * its times are read at, and the numbers an export gives cues so they come back as themselves. Pure: the ids, the
 * analysis and the song's length are handed in; nothing here reads a store (engine/reaperImport.ts applies a plan).
 */
import type { Cue, CueOrigin } from './state';
import { FPS, SECCOLORS, type Analysis, type Section } from './analysis';
import { cueOwnedByUser, reaperLinked } from './cueOrigin';
import { deptColor } from '@/theme/tokens';
import { fmt } from '@/time/smpte';
import type { ReaperFile } from './reaper';

/** trim, lower case, whitespace runs as one space — how a marker's name is matched with a cue's */
export const normName = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** the colour a department-coloured marker shows on REAPER of the other system (its R and B swapped) */
const swapRB = (hex: string) => `#${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}`;
const DEPT_COLOURS = Object.entries(deptColor) as [string, string][];
const isDeptColour = (c: string, dept: string) => { const d = (deptColor as Record<string, string>)[dept]; return !!d && (c === d || c === swapRB(d)); };
const deptOfColour = (c: string) => DEPT_COLOURS.find(([, d]) => c === d || c === swapRB(d))?.[0] ?? null;
const DEPT_PREFIX = /^(LX|LIGHTING|LIGHTS|VID|VIDEO|AUD|AUDIO|PYRO|LASER|STAGE|CAM|CAMERA)\s*(·|:|-|—)\s*/i;
const PREFIX_DEPT: Record<string, string> = { LX: 'lighting', LIGHTING: 'lighting', LIGHTS: 'lighting', VID: 'video', VIDEO: 'video', AUD: 'audio', AUDIO: 'audio', PYRO: 'pyro', LASER: 'laser', STAGE: 'stage', CAM: 'camera', CAMERA: 'camera' };
/** the GAP a region-less stretch of the song becomes (SECCOLORS[7]) */
const GAP_COLOUR = '#a8aec0';

// sections.ts' minSectionLen and energyOver — the same formulas, here so the planner stays pure (reaperPlan.test.ts
// checks them against sections.ts)
const minSectionLen = (A: Analysis) => Math.max(0.5, A.beatDur * 2);
function energyOver(A: Analysis, start: number, end: number): number {
  const a = Math.max(0, Math.round(start * FPS));
  const b = Math.min(A.C.energy.length, Math.round(end * FPS));
  let s = 0;
  for (let i = a; i < b; i++) s += A.C.energy[i];
  return b > a ? s / (b - a) : 0;
}

const stemOf = (p: string) => p.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').toLowerCase();
const baseOf = (p: string) => p.replace(/^.*[\\/]/, '');

/**
 * Where a file's times are in the song. A .rpp: the item that plays the song's audio file (its file name without the
 * extension, the earliest item), `t = (pos − position) × playrate + soffs + startpos`; no such item → the project's own
 * times, said as a warning. A CSV or .mid: the song is taken to start at REAPER's 0:00 — always a warning (check one cue);
 * a CSV in Hours:Minutes:Seconds:Frames is song time already.
 *
 * `spans`: the project time the song plays in a .rpp — the item, and every other item of its file that plays on at the
 * same song time (the item split in REAPER). A marker or region outside them is another song's (a whole-show or DJ-mix
 * project: the next song's PYRO cue, the previous song's markers before a trimmed start) and is left out. No spans (no
 * item, a CSV, a .mid, an item with no length): only the song's own length bounds the times.
 *
 * `otherSongFiles`: the audio files of the set list's other songs. Where an item of one of them starts over this song's
 * (a DJ mix, a crossfade, an acapella laid over it) the project is that song's for as long as that item plays (`next`):
 * each marker goes to one song only, the one whose item started last — so the next song's PYRO is not this song's too,
 * and this song's markers after an overlay ends are its own again. One that started before this song's and plays on
 * over its start (`prev`) leaves its markers there to this song. Items of any other file (a click, a stem, an effect)
 * are no song.
 */
export function songTimeMap(file: ReaperFile, songFileName: string, otherSongFiles: readonly string[] = []): SongTimeMap {
  const identity = (pos: number) => pos;
  if (file.format === 'csv' && file.songTime) return { map: identity, base: file.timing, warn: true };
  if (file.format !== 'rpp') return { map: identity, base: 'times read as if REAPER\'s 0:00 is the song\'s start — check one cue', warn: true };
  const want = stemOf(songFileName);
  const hits = file.items.filter((it) => it.file && stemOf(it.file) === want).sort((a, b) => a.position - b.position);
  if (!hits.length) return { map: identity, base: `no item plays ${baseOf(songFileName)} — times read from the project start`, warn: true };
  const it = hits[0];
  const rateOf = (x: typeof it) => (x.playrate > 0 ? x.playrate : 1);
  const rate = rateOf(it);
  const mapOf = (x: typeof it) => (pos: number) => (pos - x.position) * rateOf(x) + x.soffs + x.startpos;
  const map = mapOf(it);
  // the items that play the song on at the same song time as the first (a split item); a copy elsewhere is not the song
  const same = hits.filter((x) => rateOf(x) === rate && Math.abs(mapOf(x)(x.position) - map(x.position)) <= 0.002);
  const spans = same.every((x) => x.length > 0) ? same.map((x) => [x.position, x.position + x.length] as [number, number]) : [];
  let next: SongTimeMap['next'];
  let prev: SongTimeMap['prev'];
  if (spans.length) {
    const songs = new Set(otherSongFiles.map(stemOf).filter((s) => s && s !== want));
    const others = file.items.filter((x) => x.file && x.length > 0 && songs.has(stemOf(x.file)));
    const lo = Math.min(...spans.map(([a]) => a));
    const within = (p: number) => spans.some(([a, b]) => p > a + 0.001 && p < b - 0.001);
    const later = others.filter((x) => x.position > lo + 0.001 && within(x.position)).sort((a, b) => a.position - b.position);
    const before = others.filter((x) => x.position <= lo + 0.001 && x.position + x.length > lo + 0.001).sort((a, b) => b.position + b.length - (a.position + a.length))[0];
    if (later.length) next = later.map((x) => ({ at: x.position, until: x.position + x.length, name: baseOf(x.file) }));
    if (before) prev = { until: before.position + before.length, name: baseOf(before.file) };
  }
  return {
    map,
    base: `item "${baseOf(it.file)}" at ${fmt(it.position)}${rate !== 1 ? ` at ${Number(rate.toFixed(4))}×` : ''}`,
    warn: false,
    // (an item that starts the song at REAPER's 0:00 reads the project's times as they are: a CSV of it places the same)
    item: rate === 1 && Math.abs(it.position - it.soffs - it.startpos) <= 0.0005 ? 'zero' : 'off',
    ...(hits.length > 1 && { note: `${hits.length} items play ${baseOf(it.file)} — times are read from the first one` }),
    ...(spans.length && { spans }),
    ...(next && { next }),
    ...(prev && { prev }),
  };
}

export interface SongTimeMap {
  map: (pos: number) => number; base: string; warn: boolean; note?: string; spans?: [number, number][];
  /** a .rpp read through the item that plays the song: one that starts the song at REAPER's 0:00 ('zero': its project
   *  times are song times), or not ('off') */
  item?: 'zero' | 'off';
  /** the other set-list songs' items that start over this song's, in order: where one plays the project is that song's */
  next?: { at: number; until: number; name: string }[];
  /** another set-list song's item that started before this song's and plays on over it, up to `until` */
  prev?: { until: number; name: string };
}

/** 'another song': inside the song's length, but outside the item that plays it, or where the next song's item starts */
export type MarkAction = 'new' | 'updated' | 'same' | 'already here' | 'outside' | 'another song';

export interface ReaperPlan {
  /** the whole new list, sorted by t */
  cues: Cue[];
  added: number; updated: number; unchanged: number; removed: number; keptLinked: number; keptUser: number; alreadyHere: number; outside: number;
  /** of `outside` and `regionsOutside`: inside the song's length, but outside the item that plays the song (another song's) */
  outsideItem: number;
  /** of `outside` and `regionsOutside`, by song: where another set-list song's item that started later plays over this
   *  song's — left to that song */
  toNext: { n: number; name: string }[] | null;
  /** markers kept where another set-list song's item, started before this song's, still plays — this song's, it starts later */
  fromPrev: { n: number; name: string } | null;
  /** paired cues the .rpp placed through an item off REAPER's 0:00 that this file (read from 0:00) would move: left where they are */
  timesKept: number;
  removedIds: string[]; removedNames: string[]; firstChangedId?: string;
  /** each cue the import moved; `was` its name before the import when REAPER renamed it too (a LightAct trigger copied that name) */
  moved: { id: string; name: string; from: number; to: number; was?: string }[];
  /** 'M5 now names "flames" (was "confetti") — added as a new cue' */
  numberRenamed: string[];
  /** 'M1 "Intro hit" → 0:12.40' (the first three imported cues, for the note) */
  firstThree: string[];
  sections: Section[] | null; regionsLeft: string | null; gaps: number; overlapped: number; regionsOutside: number; replacedEdited: boolean;
  /** markers and regions that land inside the song — none of either is a refusal (R14) */
  markersInside: number; regionsInside: number;
  /** every marker of the file, in song-time order, with what the import does with it (get_reaper_file) */
  marks: { num: number | null; name: string; songSec: number | null; action: MarkAction }[];
}

/** `pos`: the marker's own time in the file (ms) — REAPER's project time */
interface Incoming { fi: number; num?: number; name: string; ms: number; pos: number; t: number; inside: boolean; color?: string; key: string; action: MarkAction }

/** a time within this of the cue's is the cue's own: StruKture's export rounds (a CSV to whole ms, a .rpp to 6 decimals) */
const SAME_T = 0.001;

/** two origins with the same fields, whatever order they were written in */
const sameOrigin = (a: CueOrigin, b: CueOrigin) => {
  const sig = (x: CueOrigin) => JSON.stringify(Object.entries(x).filter(([, v]) => v !== undefined).sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0)));
  return sig(a) === sig(b);
};

/**
 * Plan an import. Cues: a marker pairs with the cue an earlier import made of it — by its number (same name, or within
 * 2 s), else by its name within 2 s — and that cue is updated in place (its id, department and notes always kept; its
 * time only when REAPER moved the marker in the song; its name only when the user has not renamed it). A marker that is
 * already one of the song's own cues (same name, within 2 ms) is not added twice. Cues the file no longer has go, unless
 * the user gave them something of their own or they are the user's own, numbered by an export. Cues without a REAPER
 * origin are never touched, and a cue the user placed stays theirs whatever round trips it went through.
 * Sections: the regions as the song's structure, holes of a section length or more filled as GAP.
 *
 * Times: `ms` is the song time the file places a marker at. A .rpp read through an item off REAPER's 0:00 (`item`
 * 'off') also records the marker's project time (`pos`). A file that does not place the song by its item (a CSV, a .mid,
 * a .rpp with no item of the song) is read from REAPER's 0:00: it finds such a cue by that project time and never moves
 * it (it cannot know where the item is; the LOG says how many it left). A .rpp read through the song's item — wherever
 * it is, at 0:00 too (StruKture's own export) — places the cue again.
 */
export function planReaperImport(o: { cues: Cue[]; file: ReaperFile; map: (pos: number) => number; dur: number; A: Analysis | null; regionsWhy?: string; sectionsEdited?: boolean; newId: () => string; spans?: readonly (readonly [number, number])[]; item?: SongTimeMap['item']; next?: SongTimeMap['next']; prev?: SongTimeMap['prev'] }): ReaperPlan {
  const { file, dur } = o;
  const place = (pos: number) => (file.songTime ? pos : o.map(pos));
  // the project time the song plays in (songTimeMap): a marker or region outside it is another song's
  const spans = !file.songTime && o.spans?.length ? o.spans : null;
  const inItem = (pos: number) => !spans || spans.some(([a, b]) => pos >= a - 0.001 && pos <= b + 0.001);
  // a DJ mix: where another set-list song's item that started later plays, the project is that song's (the last started)
  const nexts = spans && o.next?.length ? o.next : [];
  const prev = spans && o.prev ? o.prev : null;
  const laterAt = (pos: number) => { for (let k = nexts.length - 1; k >= 0; k--) if (pos >= nexts[k].at - 0.001 && pos <= nexts[k].until + 0.001) return nexts[k]; return null; };
  // the file places the song by its item (song times); off REAPER's 0:00 each marker also records its project time
  const placed = !file.songTime && !!o.item;
  const item = placed && o.item === 'off';
  // a cue the .rpp placed through an item off 0:00, in a file read from REAPER's 0:00: found by its project time
  const byPos = (c: Cue) => c.src?.pos != null && !placed && !file.songTime;
  const apart = (c: Cue, m: Incoming) => (byPos(c) ? Math.abs(c.src!.pos! - m.pos) / 1000 : Math.abs(c.t - m.t));
  const toNext = new Map<string, number>();
  const giveNext = (name: string) => toNext.set(name, (toNext.get(name) ?? 0) + 1);
  let fromPrev = 0;
  const plan: ReaperPlan = {
    cues: o.cues, added: 0, updated: 0, unchanged: 0, removed: 0, keptLinked: 0, keptUser: 0, alreadyHere: 0, outside: 0, outsideItem: 0, toNext: null, fromPrev: null, timesKept: 0,
    removedIds: [], removedNames: [], moved: [], numberRenamed: [], firstThree: [],
    sections: null, regionsLeft: null, gaps: 0, overlapped: 0, regionsOutside: 0, replacedEdited: false, markersInside: 0, regionsInside: 0, marks: [],
  };

  // ---- cues ----
  if (file.markers.length) {
    const ins = file.markers.map((m, fi): Incoming => {
      const raw = place(m.pos);
      const inSong = Number.isFinite(raw) && raw >= -0.001 && raw <= dur + 0.001;
      const theirs = inSong && inItem(m.pos) ? laterAt(m.pos) : null;
      const inside = inSong && inItem(m.pos) && !theirs;
      if (inSong && !inItem(m.pos)) plan.outsideItem++;
      else if (theirs) giveNext(theirs.name);
      if (inside && prev && m.pos <= prev.until + 0.001) fromPrev++;
      // ms: the song time the file places it at — REAPER moving the song's item moves the cue, moving both does not
      return { fi, ...(m.num != null && { num: m.num }), name: m.name, ms: Math.round((Number.isFinite(raw) ? raw : m.pos) * 1000), pos: Math.round(m.pos * 1000), t: inside ? Math.max(0, Math.min(dur, raw)) : raw, inside, ...(m.color && { color: m.color.toLowerCase() }), key: '', action: inside ? 'new' : inSong ? 'another song' : 'outside' };
    });
    ins.sort((a, b) => (a.t - b.t) || a.fi - b.fi);
    const seen = new Map<string, number>();
    for (const m of ins) {
      const base = m.num != null ? `m${m.num}` : `n:${normName(m.name)}`;
      const k = (seen.get(base) ?? 0) + 1;
      seen.set(base, k);
      m.key = k === 1 ? base : `${base}.${k}`;
    }
    const inside = ins.filter((m) => m.inside);
    plan.outside = ins.length - inside.length;
    plan.markersInside = inside.length;

    const R = o.cues.filter((c) => c.src?.kind === 'reaper');
    const used = new Set<string>();
    const pair = new Map<Incoming, Cue>();
    const here = new Set<Incoming>();
    const renamedFrom = new Map<Incoming, Cue>();
    // a cue's names as a marker can carry them: REAPER's last one, and the cue's own (an export writes the cue's name)
    const named = (c: Cue, m: Incoming) => { const n = normName(m.name); return normName(c.src?.name ?? c.name) === n || normName(c.name) === n; };
    // pass A — by number: the key or the number an export gave the cue, and the same name or within 2 s (a renumbered
    // marker far away is another marker)
    for (const m of inside) {
      if (!m.key.startsWith('m')) continue;
      const old = R.find((c) => !used.has(c.id) && (c.src!.key === m.key || c.src!.link === m.key));
      if (!old) continue;
      if (named(old, m) || apart(old, m) <= 2) { pair.set(m, old); used.add(old.id); }
      else renamedFrom.set(m, old);
    }
    // pass C — the song already has it as its own (or an adopted rekordbox) cue: same name, within 2 ms
    const own = o.cues.filter((c) => c.src?.kind !== 'reaper');
    for (const m of inside) {
      if (pair.has(m)) continue;
      if (own.some((c) => normName(c.name) === normName(m.name) && Math.abs(c.t - m.t) <= 0.002)) here.add(m);
    }
    // pass B — by name, within 2 s, the nearest
    for (const m of inside) {
      if (pair.has(m) || here.has(m)) continue;
      let best: Cue | null = null;
      for (const c of R) {
        if (used.has(c.id) || !named(c, m) || apart(c, m) > 2) continue;
        if (!best || apart(c, m) < apart(best, m)) best = c;
      }
      if (best) { pair.set(m, best); used.add(best.id); }
    }

    const replaced = new Map<string, Cue>();
    const changedIds: { id: string; t: number }[] = [];
    for (const [m, old] of pair) {
      const s = old.src!;
      // a file that does not place the song by its item (a CSV, a .mid) cannot place a cue the .rpp placed through an
      // item off REAPER's 0:00: it leaves the cue where it is (with the .rpp's reading) whatever it says — counted when it
      // says another time
      const fromZero = s.pos != null && !placed;
      // REAPER has not moved it in the song (a StruKture nudge stays), or the file only rounded the cue's own time; a
      // file read from 0:00 compares its project time (an H:M:S:F list is song time already)
      const unmoved = s.ms != null && (byPos(old) ? Math.abs(s.pos! - m.pos) <= 1 : Math.abs(s.ms - m.ms) <= 1);
      const keepT = fromZero || unmoved || Math.abs(m.t - old.t) <= SAME_T;
      if (fromZero && !unmoved && Math.abs(m.t - old.t) > SAME_T) plan.timesKept++;
      const t = keepT ? old.t : m.t;
      const userNamed = s.name != null && old.name !== s.name;
      const incoming = m.name.trim();
      const name = userNamed ? old.name : incoming || old.name;
      // a name the user gave stays theirs, also once REAPER carries it (an export wrote it into the file)
      const srcName = userNamed ? (incoming && normName(incoming) !== normName(old.name) ? incoming : s.name!) : name;
      const color = m.color && !isDeptColour(m.color, old.dept) ? m.color : undefined;
      // a numbered marker gives the cue its number — the one an export gave it (link) is the marker it has; a .mid cue
      // point (no number) leaves the one it has
      const keepKey = !m.key.startsWith('m') || m.key === s.key || m.key === s.link;
      const key = keepKey ? s.key : m.key;
      const link = keepKey ? s.link : undefined;
      const ms = fromZero ? s.ms! : m.ms;
      const pos = fromZero ? s.pos : item ? m.pos : undefined;
      // the user's own cue (an export numbered it) stays theirs: it records REAPER's time and name, never a department
      const src: CueOrigin = {
        kind: 'reaper', key, ms, ...(pos != null && { pos }), name: srcName,
        ...(reaperLinked(old) ? { own: true } : { dept: s.dept ?? old.dept }), ...(link != null && { link }),
      };
      const changed = t !== old.t || name !== old.name || color !== old.color || key !== s.key;
      if (!changed && sameOrigin(src, s)) { plan.unchanged++; m.action = 'same'; continue; }
      const cue: Cue = { ...old, t, name, src };
      if (color) cue.color = color; else delete cue.color;
      replaced.set(old.id, cue);
      if (changed) { plan.updated++; m.action = 'updated'; changedIds.push({ id: cue.id, t }); } else { plan.unchanged++; m.action = 'same'; }
      if (t !== old.t) plan.moved.push({ id: cue.id, name, from: old.t, to: t, ...(name !== old.name && { was: old.name }) });
    }
    for (const m of here) { plan.alreadyHere++; m.action = 'already here'; }
    const added: Cue[] = [];
    for (const m of inside) {
      if (pair.has(m) || here.has(m)) continue;
      const nm = m.name.trim() || (m.num != null ? `Marker ${m.num}` : `Marker ${m.fi + 1}`);
      const pre = DEPT_PREFIX.exec(nm);
      let dept = pre ? PREFIX_DEPT[pre[1].toUpperCase()] : 'general';
      let color = m.color;
      if (!pre && color) { const d = deptOfColour(color); if (d) { dept = d; color = undefined; } }
      if (color && isDeptColour(color, dept)) color = undefined;
      const cue: Cue = { id: o.newId(), t: m.t, name: nm, dept, notes: '', ...(color && { color }), src: { kind: 'reaper', key: m.key, ms: m.ms, ...(item && { pos: m.pos }), name: nm, dept } };
      added.push(cue);
      changedIds.push({ id: cue.id, t: m.t });
      plan.added++;
      const was = renamedFrom.get(m);
      if (was) plan.numberRenamed.push(`M${m.key.slice(1).replace(/\..*$/, '')} now names "${nm}" (was "${was.src?.name ?? was.name}") — added as a new cue`);
    }
    const gone = new Set<string>();
    for (const c of R) {
      if (used.has(c.id)) continue;
      if (reaperLinked(c)) plan.keptLinked++;
      else if (cueOwnedByUser(c)) plan.keptUser++;
      else { gone.add(c.id); plan.removedIds.push(c.id); plan.removedNames.push(c.name); }
    }
    plan.removed = gone.size;
    const next = [...o.cues.filter((c) => !gone.has(c.id)).map((c) => replaced.get(c.id) ?? c), ...added];
    plan.cues = next.map((c, i) => ({ c, i })).sort((a, b) => a.c.t - b.c.t || a.i - b.i).map((x) => x.c);
    plan.firstChangedId = changedIds.sort((a, b) => a.t - b.t)[0]?.id;
    plan.firstThree = inside.slice(0, 3).map((m) => `${m.num != null ? `M${m.num} ` : 'cue point '}"${m.name.trim()}" → ${fmt(m.t)}`);
    plan.marks = ins.map((m) => ({ num: m.num ?? null, name: m.name, songSec: m.inside ? Math.round(m.t * 1000) / 1000 : null, action: m.action }));
  }

  // ---- sections ----
  if (file.regions.length) {
    const kept: { fi: number; num?: number; name: string; s: number; e: number; color?: string }[] = [];
    // a region is cut to the project time the song plays in: the part over another song is that song's, and so is the
    // part where a later song's item plays over this one (as the markers there)
    const lo = spans ? Math.min(...spans.map(([a]) => a)) : -Infinity;
    const hi = spans ? Math.max(...spans.map(([, b]) => b)) : Infinity;
    file.regions.forEach((r, fi) => {
      const inLength = (r.end === Infinity || place(r.end) > 0.001) && place(r.start) < dur - 0.001;
      if (!(r.end > lo + 0.001) || !(r.start < hi - 0.001)) { plan.regionsOutside++; if (inLength) plan.outsideItem++; return; }
      let parts: [number, number][] = [[Math.max(r.start, lo), Math.min(r.end, hi)]];
      for (const x of nexts) {
        parts = parts.flatMap(([a, b]): [number, number][] => (x.until <= a + 0.001 || x.at >= b - 0.001 ? [[a, b]]
          : ([[a, x.at], [x.until, b]] as [number, number][]).filter(([p, q]) => q - p > 0.001)));
      }
      let landed = false;
      for (const [a, b] of parts) {
        const s0 = place(a);
        const e0 = b === Infinity ? Infinity : place(b);
        if (!(e0 > 0.001) || !(s0 < dur - 0.001)) continue;
        landed = true;
        kept.push({ fi, ...(r.num != null && { num: r.num }), name: r.name, s: Math.max(0, s0), e: Math.min(dur, e0), ...(r.color && { color: r.color.toLowerCase() }) });
      }
      if (landed) { plan.regionsInside++; return; }
      plan.regionsOutside++;
      const theirs = !parts.length && inLength ? laterAt(Math.max(r.start, lo)) : null;
      if (theirs) giveNext(theirs.name);
    });
    const A = o.A;
    if (!plan.regionsInside) plan.regionsLeft = 'none of its regions is inside the song';
    else if (!A) plan.regionsLeft = o.regionsWhy ?? 'it is not analysed yet';
    else {
      const minLen = minSectionLen(A);
      const list = kept.filter((r) => r.e - r.s >= 0.05).sort((a, b) => a.s - b.s || a.fi - b.fi);
      const starts: typeof list = [];
      for (const r of list) {
        if (starts.length && Math.abs(r.s - starts[starts.length - 1].s) <= 0.001) { plan.overlapped++; continue; }
        starts.push(r);
      }
      const out: Section[] = [];
      let cursor = 0;
      // (the two parts of a region a later song's item plays over keep one colour)
      const colourOf = new Map<number, string>();
      starts.forEach((r, k) => {
        let start = r.s;
        const gap = start - cursor;
        if (gap >= minLen) { out.push({ start: cursor, end: start, e: 0, name: 'GAP', color: GAP_COLOUR }); plan.gaps++; }
        else if (gap > 0) { const prev = out[out.length - 1]; if (prev) prev.end = start; else start = 0; }
        else if (gap < 0) {
          // it starts inside the one before (an overlap, or nested in it): that one ends here
          plan.overlapped++;
          const prev = out[out.length - 1];
          if (prev) { prev.end = start; if (prev.end - prev.start < 0.05) out.pop(); }
          const before = out[out.length - 1];
          if (before && before.end < start) before.end = start;
          else if (!before) start = 0;
        }
        const color = r.color ?? colourOf.get(r.fi) ?? SECCOLORS[k % SECCOLORS.length];
        colourOf.set(r.fi, color);
        out.push({ start, end: r.e, e: 0, name: r.name.trim() || `REGION ${r.num ?? k + 1}`, color });
        cursor = r.e;
      });
      if (out.length) {
        if (dur - cursor >= minLen) { out.push({ start: cursor, end: dur, e: 0, name: 'GAP', color: GAP_COLOUR }); plan.gaps++; }
        else out[out.length - 1].end = dur;
        for (const s of out) s.e = energyOver(A, s.start, s.end);
        plan.sections = out;
        plan.replacedEdited = !!o.sectionsEdited;
      } else plan.regionsLeft = 'none of its regions is inside the song';
    }
  }
  if (toNext.size) plan.toNext = [...toNext].map(([name, n]) => ({ n, name }));
  if (fromPrev && prev) plan.fromPrev = { n: fromPrev, name: prev.name };
  return plan;
}

/**
 * The numbers an export gives the song's cues, in time order: a REAPER cue keeps the number it came with or an earlier
 * export gave it (`link`; the first cue holding it); every other cue — the user's own, a cue point of a .mid, a repeated
 * number — gets the next free one and is stamped `m<num>` so importing the file back updates it (exportReaper: the
 * user's own cue as an export link, an imported one as its `link`); rekordbox cues go out as 9001, 9002 … and are
 * never stamped (an import gives them back as themselves: pass C).
 */
export function planReaperExport(cues: readonly Cue[]): { markers: { cue: Cue; num: number }[]; stamp: Map<string, string> } {
  const sorted = cues.map((c, i) => ({ c, i })).sort((a, b) => a.c.t - b.c.t || a.i - b.i).map((x) => x.c);
  const numOf = (c: Cue) => { const m = c.src?.kind === 'reaper' ? /^m(\d+)$/.exec(c.src.link ?? c.src.key) : null; return m ? Number(m[1]) : null; };
  const holder = new Map<number, string>();
  for (const c of sorted) { const n = numOf(c); if (n != null && !holder.has(n)) holder.set(n, c.id); }
  let next = 1;
  for (const n of holder.keys()) if (n < 9001 && n >= next) next = n + 1;
  let rb = 9001;
  const markers: { cue: Cue; num: number }[] = [];
  const stamp = new Map<string, string>();
  for (const c of sorted) {
    if (c.src?.kind === 'rb') { while (holder.has(rb)) rb++; markers.push({ cue: c, num: rb++ }); continue; }
    // a Live Set's locator cue [0.53.0] keeps its origin (the next set import finds it by it): numbered, never stamped —
    // the file read back finds it as one of the song's own (pass C)
    if (c.src?.kind === 'ableton') { while (holder.has(next)) next++; markers.push({ cue: c, num: next++ }); continue; }
    const n = numOf(c);
    if (n != null && holder.get(n) === c.id) { markers.push({ cue: c, num: n }); continue; }
    while (holder.has(next)) next++;
    const k = next++;
    markers.push({ cue: c, num: k });
    stamp.set(c.id, `m${k}`);
  }
  return { markers, stamp };
}
