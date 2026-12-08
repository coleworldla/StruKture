/**
 * ADOPT CUES, the plan [0.40.0] — pure (no stores): the DJ's rekordbox hot cues A–H and memory points as a set-list song's
 * GENERAL cues, at rekordbox time + DECK SYNC › TRIM (where FOLLOW plays them, deckFollow.ts). Adopting again pairs each
 * cue by its rekordbox key (src.key) and updates it in place — its id never changes — and keeps what the user did: a
 * nudge keeps its offset (the delta rule), a name, department or notes the user gave a cue stay theirs, and an owned cue
 * rekordbox moved or renamed is held where the user placed it and reported. A source that carries less (an older
 * player's list: hot cues A–C and memory points, no names or colours) never pairs, removes or recolours a cue outside what it
 * can carry, and never moves one by the few milliseconds its half-frame times round to.
 * engine/deckCues.ts runs the plan (the bridge, the undo step, the LOG).
 */
import type { Cue } from './state';
import { deckLabel, isMixPlayer, type CueSkip, type CueTier, type DeckMatch, type DjDeck, type DjLink, type DjTrack, type SongLike } from './deckMatch';
import { cueOriginWhat, cueOwnedByUser } from './cueOrigin';

/** one rekordbox cue as the player or the XML gives it: hot 0 = a memory point, 1-8 = hot cue A-H; times in ms at 100 % */
export interface DeckCue { hot: number; loop: boolean; startMs: number; endMs: number | null; name: string; color: string | null }
export type CueListSource = 'ext' | 'std' | 'anlz' | 'xml';
/** what a source can carry: hot cues up to `hotMax` letters, memory points, names, colours (native CueList's scope); stepMs:
 *  how coarse its times are (absent = to the millisecond) */
export interface AdoptScope { hotMax: number; memory: boolean; names: boolean; colours: boolean; stepMs?: number }
/** the player's older list (std) keeps its times in half-frames (1/150 s, ProDjLinkDbClient parseCueList): each time it gives
 *  can be up to 3.4 ms off rekordbox's own [0.40.0] */
export const STD_STEP_MS = 1000 / 150;
/** a cue list silent on this many tracks in a row is no longer asked of that player (native ProDjLinkService::kCueSilentTracks) */
export const CUE_SILENT_TRACKS = 3;
/** the player's extended list and the rekordbox XML carry everything */
export const FULL_SCOPE: AdoptScope = { hotMax: 8, memory: true, names: true, colours: true };
export const HOT_LETTERS = 'ABCDEFGH';
/** a cue this close outside the song is put on its edge; further out it is left out */
export const ADOPT_EDGE_SEC = 0.25;
/** a memory point the DJ moved this little is the same point; an owned cue moved more is held */
export const MEMORY_MATCH_MS = 500;
/** cues taken from one source */
export const ADOPT_MAX = 128;
const NAME_MAX = 120;
/** two times this close are the same place (s) */
const SAME_T = 0.0005;

export { cueOriginWhat as rbCueWhat } from './cueOrigin';

/** 'hot:A' · 'mem:<round(startMs)>' · 'memloop:<round(startMs)>' */
export function rbCueKey(c: DeckCue): string {
  if (c.hot >= 1 && c.hot <= 8) return `hot:${HOT_LETTERS[c.hot - 1]}`;
  return `${c.loop ? 'memloop' : 'mem'}:${Math.round(c.startMs)}`;
}

/** 'A · Drop' · 'HOT CUE B' · 'HOT LOOP C' · the DJ's name of a memory point · 'MEMORY CUE' · 'MEMORY LOOP' */
export function rbCueName(c: DeckCue): string {
  const dj = (c.name || '').trim();
  let name: string;
  if (c.hot >= 1 && c.hot <= 8) {
    const letter = HOT_LETTERS[c.hot - 1];
    name = dj ? `${letter} · ${dj}` : `${c.loop ? 'HOT LOOP' : 'HOT CUE'} ${letter}`;
  } else name = dj || (c.loop ? 'MEMORY LOOP' : 'MEMORY CUE');
  return name.slice(0, NAME_MAX).trim();
}

/** a time the older list gave: on its half-frame grid (lround(halfFrames × 1000 / 150)) */
const onHalfFrameGrid = (ms: number): boolean => Math.round(Math.round(ms * 0.15) * 1000 / 150) === ms;

const COLOUR = /^#[0-9a-f]{6}$/i;
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The host's cue array (djLinkTrackCues: [{hot, loop, startMs, endMs, name, rgb, colorId}]), checked: bad entries dropped. */
export function cuesFromReply(list: unknown): DeckCue[] {
  if (!Array.isArray(list)) return [];
  const out: DeckCue[] = [];
  for (const v of list) {
    if (!v || typeof v !== 'object') continue;
    const o = v as Record<string, unknown>;
    if (!Number.isInteger(o.hot) || (o.hot as number) < 0 || (o.hot as number) > 8) continue;
    if (!fin(o.startMs) || o.startMs < 0) continue;
    if (o.name != null && typeof o.name !== 'string') continue;
    // a loop needs its end after its start; without one it is a point
    const loop = o.loop === true && fin(o.endMs) && o.endMs > o.startMs;
    out.push({
      hot: o.hot as number, loop, startMs: o.startMs, endMs: loop ? (o.endMs as number) : null, name: typeof o.name === 'string' ? o.name : '',
      color: typeof o.rgb === 'string' && COLOUR.test(o.rgb) ? o.rgb.toLowerCase() : null,
    });
  }
  return out;
}

/** The rekordbox XML's cues of a linked song: Num 0-7 → hot cue A-H, -1 → a memory point; Type 4 with its End → a loop. */
export function cuesFromXml(link: DjLink | undefined): DeckCue[] {
  const out: DeckCue[] = [];
  for (const m of link?.cues ?? []) {
    if (!fin(m.start) || m.start < 0) continue;
    const num = Math.round(m.num);
    if (num > 7) continue;
    const startMs = Math.round(m.start * 1000);
    const endMs = m.end != null && fin(m.end) ? Math.round(m.end * 1000) : null;
    const loop = m.type === 4 && endMs != null && endMs > startMs;
    out.push({ hot: num >= 0 ? num + 1 : 0, loop, startMs, endMs: loop ? endMs : null, name: m.name || '', color: m.color && COLOUR.test(m.color) ? m.color.toLowerCase() : null });
  }
  return out;
}

/** The reply's scope; anything missing reads as "cannot carry it" (false / 0). */
export function scopeFromReply(v: unknown): AdoptScope {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const hot = fin(o.hotMax) ? Math.max(0, Math.min(8, Math.round(o.hotMax))) : 0;
  return { hotMax: hot, memory: o.memory === true, names: o.names === true, colours: o.colours === true, ...(fin(o.stepMs) && o.stepMs > 1 && { stepMs: o.stepMs }) };
}

export interface AdoptHeld { id: string; name: string; dept: string; t: number; newT: number; what: string; newName: string }
export interface AdoptPlan {
  cues: Cue[]; added: number; updated: number; unchanged: number; removed: number; kept: number; held: number; dropped: number; skipped: number; taken: number;
  firstId: string | null; removedIds: string[]; heldList: AdoptHeld[]; moved: { id: string; name: string; from: number; to: number }[]; partial: boolean;
}

/** a JSON text with sorted keys, so two cues compare equal whatever order their fields were written in */
function canon(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canon).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canon(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}
const withoutNum = (c: Cue): Cue => { const x = { ...c }; delete x.num; return x; };
const round6 = (t: number): number => Math.round(t * 1e6) / 1e6;

/** an own (adopted) cue this source can speak for: a hot cue whose letter it carries, a memory point when it carries them */
function inScope(key: string, scope: AdoptScope): boolean {
  if (key.startsWith('hot:')) { const i = HOT_LETTERS.indexOf(key.slice(4)); return key.length === 5 && i >= 0 && i < scope.hotMax; }
  if (key.startsWith('mem:') || key.startsWith('memloop:')) return scope.memory;
  return false;
}
const prefixOf = (key: string): string => key.slice(0, key.indexOf(':') + 1);

/**
 * The song's cues after an adopt (`existing` is never mutated). Pairs by key, then memory points by time (≤ 500 ms);
 * a pair follows rekordbox and TRIM by the delta rule; an unpaired own cue goes unless the user gave it something.
 */
export function planAdopt(existing: readonly Cue[], incoming: readonly DeckCue[], o: { trimMs: number; durSec: number | null; newId: () => string; scope: AdoptScope }): AdoptPlan {
  const { trimMs, durSec, scope } = o;
  const clamp = (t: number) => Math.max(0, durSec != null ? Math.min(durSec, t) : t);
  // a coarse source's rounding (the older list's half-frames): a cue within it of where it was has not moved [0.40.0]
  const coarseMs = (scope.stepMs ?? 0) > 1 ? scope.stepMs! / 2 + 0.5 : 0;
  const stdRoundMs = STD_STEP_MS / 2 + 0.5;
  let skipped = 0, dropped = 0;

  // 1. incoming, in scope only, earliest first: one cue a key, ADOPT_MAX at most, inside the song (± ADOPT_EDGE_SEC)
  const fresh: { c: DeckCue; key: string; t: number }[] = [];
  const seen = new Set<string>();
  const sorted = incoming.filter((c) => (c.hot >= 1 ? c.hot - 1 < scope.hotMax : scope.memory)).slice().sort((a, b) => a.startMs - b.startMs);
  for (const c of sorted) {
    const key = rbCueKey(c);
    if (seen.has(key) || seen.size >= ADOPT_MAX) { skipped++; continue; }
    seen.add(key);
    const raw = Math.round(c.startMs + trimMs) / 1000;
    if (raw < -ADOPT_EDGE_SEC || (durSec != null && raw > durSec + ADOPT_EDGE_SEC)) { dropped++; continue; }
    fresh.push({ c, key, t: clamp(raw) });
  }

  // 2. the cues this source speaks for, and everything else (the user's, REAPER's, generated, rb cues outside its scope)
  const own: Cue[] = [];
  const others: Cue[] = [];
  for (const c of existing) (c.src?.kind === 'rb' && inScope(c.src.key, scope) ? own : others).push(c);

  // 3. pair: the same key first (two own cues with one key: the nearest by rekordbox time), then memory points by time
  const pairOf = new Map<number, Cue>();
  const paired = new Set<Cue>();
  const dist = (old: Cue, c: DeckCue) => (old.src?.ms != null ? Math.abs(old.src.ms - c.startMs) : Infinity);
  fresh.forEach((f, i) => {
    const same = own.filter((x) => !paired.has(x) && x.src!.key === f.key);
    if (!same.length) return;
    const best = same.reduce((a, b) => (dist(b, f.c) < dist(a, f.c) ? b : a));
    pairOf.set(i, best); paired.add(best);
  });
  const near: { i: number; old: Cue; d: number }[] = [];
  fresh.forEach((f, i) => {
    if (pairOf.has(i) || f.c.hot >= 1) return;
    for (const old of own) {
      if (paired.has(old) || prefixOf(old.src!.key) !== prefixOf(f.key)) continue;
      const d = dist(old, f.c);
      if (d <= MEMORY_MATCH_MS) near.push({ i, old, d });
    }
  });
  near.sort((a, b) => a.d - b.d);
  for (const n of near) if (!pairOf.has(n.i) && !paired.has(n.old)) { pairOf.set(n.i, n.old); paired.add(n.old); }

  // 4. each pair follows rekordbox and TRIM, unless the user owns the cue and rekordbox moved or renamed it: then it is held
  const out: Cue[] = others.map((c) => ({ ...c }));
  const heldList: AdoptHeld[] = [];
  const moved: AdoptPlan['moved'] = [];
  const changedIds: { id: string; t: number }[] = [];
  let updated = 0, unchanged = 0, added = 0;
  fresh.forEach((f, i) => {
    const old = pairOf.get(i);
    let c = f.c;
    let key = f.key;
    let ft = f.t;
    // `unnamed`: the name is StruKture's placeholder, the source sent none [0.40.0]
    const srcOf = (name: string, dept: string, unnamed: boolean) => ({
      kind: 'rb' as const, key, ms: c.startMs, ...(c.loop && c.endMs != null && { endMs: c.endMs }), trimMs, name, dept, ...(unnamed && { unnamed: true }),
    });
    if (!old) {
      // 5. a cue the song does not have yet
      const name = rbCueName(c);
      const id = o.newId();
      out.push({ id, t: ft, name, dept: 'general', notes: '', ...(c.color && scope.colours && { color: c.color }), src: srcOf(name, 'general', !scope.names) });
      changedIds.push({ id, t: ft }); added++;
      return;
    }
    const os = old.src!;
    // a coarse source (the older list) gives the cue within its rounding of the exact time it has: the same place — that time,
    // its loop's end and its key stay, so switching between sources never moves a cue by a rounding [0.40.0]
    if (coarseMs && os.ms != null && Math.abs(c.startMs - os.ms) <= coarseMs) {
      const endMs = c.loop && c.endMs != null && os.endMs != null && Math.abs(c.endMs - os.endMs) <= coarseMs ? os.endMs : c.endMs;
      c = { ...c, startMs: os.ms, endMs };
      if (!key.startsWith('hot:') && prefixOf(os.key) === prefixOf(key)) key = os.key;
      ft = clamp(Math.round(c.startMs + trimMs) / 1000);
    }
    // and the other way: a time the older list gave, refined by an exact source within that rounding (the same TRIM), is put at
    // the exact time but did not move — no LightAct warning for it
    const refined = !coarseMs && os.ms != null && c.startMs !== os.ms && onHalfFrameGrid(os.ms) && Math.abs(c.startMs - os.ms) <= stdRoundMs
      && os.trimMs === trimMs;
    const deltaMs = c.startMs - (os.ms ?? c.startMs);
    const newName = scope.names ? rbCueName(c) : (os.name ?? old.name);
    // a name recorded from a source that sends none ('HOT CUE A' from the older list) is not rekordbox's: the DJ's own name
    // arriving from a fuller source is no rename by rekordbox, and holds nothing [0.40.0]
    const rbRenamed = scope.names && os.name != null && !os.unnamed && newName !== os.name;
    const owned = cueOwnedByUser(old);
    const wouldHold = owned && (Math.abs(deltaMs) > MEMORY_MATCH_MS || rbRenamed);
    const sitsThere = Math.abs(old.t - ft) <= SAME_T && (!rbRenamed || old.name === newName);
    if (wouldHold && !sitsThere) {
      // left exactly as it was, src too: the next adopt reports it again until the user moves it or deletes it
      out.push({ ...old });
      heldList.push({ id: old.id, name: old.name, dept: old.dept, t: old.t, newT: ft, what: cueOriginWhat(old), newName });
      return;
    }
    // the delta rule: what rekordbox and TRIM moved since the last adopt is applied, the user's own nudge stays; a cue the
    // user already put where rekordbox now has it stays there. The nudge is measured from where the last adopt placed the cue
    // — on the song's edge when it fell just outside — so an edge never adds a shift that was never applied [0.40.0]
    const placedAt = os.ms != null && os.trimMs != null ? clamp(Math.round(os.ms + os.trimMs) / 1000) : null;
    const shiftMs = os.ms != null && os.trimMs != null ? (c.startMs + trimMs) - (os.ms + os.trimMs) : null;
    const tNew = wouldHold ? old.t : placedAt == null || shiftMs == null ? ft : shiftMs === 0 ? old.t : clamp(round6(ft + (old.t - placedAt)));
    // a rename by the user is never overwritten
    const name = os.name != null && old.name !== os.name ? old.name : newName;
    const next: Cue = { ...withoutNum(old), t: tNew, name, src: srcOf(newName, os.dept ?? 'general', !scope.names && os.unnamed === true) };
    const colour = scope.colours ? (c.color ?? undefined) : old.color;
    if (colour === undefined) delete next.color; else next.color = colour;
    if (canon(next) === canon(withoutNum(old))) { out.push({ ...old }); unchanged++; return; }
    out.push(next); updated++;
    changedIds.push({ id: old.id, t: tNew });
    if (Math.abs(tNew - old.t) > SAME_T && !refined) moved.push({ id: old.id, name: old.name, from: old.t, to: tNew });
  });

  // 6. an own cue rekordbox no longer has: kept when the user gave it something, else removed
  const removedIds: string[] = [];
  let kept = 0;
  for (const c of own) {
    if (paired.has(c)) continue;
    if (cueOwnedByUser(c)) { out.push({ ...c }); kept++; } else removedIds.push(c.id);
  }

  // 7. stable by time
  const cues = out.map((c, k) => ({ c, k })).sort((a, b) => a.c.t - b.c.t || a.k - b.k).map((x) => x.c);
  const first = changedIds.slice().sort((a, b) => a.t - b.t)[0];
  return {
    cues, added, updated, unchanged, removed: removedIds.length, kept, held: heldList.length, dropped, skipped, taken: added + updated + unchanged,
    firstId: first?.id ?? null, removedIds, heldList, moved, partial: scope.hotMax < 8 || !scope.memory,
  };
}

const quoted = (s: string) => `“${s}”`;

const LIST_NAME: Record<CueTier, string> = { ext: 'its full cue list', std: 'its older cue list', anlz: 'the cue tags of its analysis file' };
const listNames = (tiers: readonly CueTier[]): string => {
  const n = tiers.map((t) => LIST_NAME[t] ?? t);
  return n.length <= 1 ? (n[0] ?? '') : `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
};
const NO_LIST = '(TRACK DETAILS off in DECK SYNC › NETWORK, a file rekordbox has not analysed, or a player that shares none)';
/** no cue list read — never "rekordbox has none", which only a list that came with no cue on it may say (an older host's 0
 *  without a source too) [0.40.0] */
const noList = (t: DjTrack): boolean => t.cues === -1 || (t.cues === 0 && !t.cueSource);

/** a track whose details came but whose cues StruKture never asked for (cueState '' and no list held): it asks a player only
 *  while it holds a player number on the network with TRACK DETAILS on, so listen only, TRACK DETAILS off or a number a player
 *  took leave them unasked until it holds one again — never "the player sent no cue list". A track that still holds a list
 *  (cueSource) was asked: its re-read on a reload was dropped, and the list it holds is the last read's [0.40.0] */
export const cuesNotAsked = (t: { state?: string; cueState?: string; cueSource?: string }): boolean => t.state === 'ok' && t.cueState === '' && !t.cueSource;
/** a track whose cue read came back: 'done', or '' while it still holds the list of a read whose re-read was dropped [0.40.0] */
const cuesRead = (t: { state?: string; cueState?: string; cueSource?: string }): boolean =>
  t.state === 'ok' && (t.cueState === 'done' || (t.cueState === '' && !!t.cueSource));
/** why a track's cues were not asked: `who` is 'the player', 'player 2' or 'it' */
export const notAskedWhy = (who = 'the player'): string =>
  `StruKture has not asked ${who} for this track's cues: it asks only while it holds a player number on the Pro DJ Link network and TRACK DETAILS is on (DECK SYNC › NETWORK), and asks them once it does again`;

/** a list answered with another reply type: "none" for this track — the host does not know which of the two it is [0.40.0] */
const refusedWhy = (tiers: readonly CueTier[]): string =>
  `it answered “none” to ${listNames(tiers)} (a file rekordbox has not analysed, or a player that does not share ${tiers.length === 1 ? 'it' : 'them'})`;

/**
 * Why a deck's read came back without a cue list, when the host says [0.40.0]: the cues were not asked, the read failed, a list
 * did not come in time, the lists left are ones the player is no longer asked for, or the player answered "none" to them. '' =
 * it does not say (TRACK DETAILS off, an older host).
 */
export function cueReadWhy(t: Pick<DjTrack, 'cueError' | 'cueUnanswered' | 'cueSkipped'> & Partial<Pick<DjTrack, 'state' | 'cueState' | 'cueSource' | 'cueRefused'>>): string {
  if (cuesNotAsked(t)) return notAskedWhy();
  if (t.cueError) return `its cues could not be read (${t.cueError}) — load the track again to read them again`;
  if (t.cueUnanswered?.length) return `${listNames(t.cueUnanswered)} did not come in time — load the track again to ask again`;
  if (t.cueSkipped?.length) return `it is no longer asked for ${listNames(t.cueSkipped)} (DECK SYNC's LOG says why) — load the track again, or change its media, to ask again`;
  if (t.cueRefused?.length) return refusedWhy(t.cueRefused);
  return '';
}

/** DECK VIEWER's and CUE SHEET's words on a deck's older list (std) [0.40.0]: what it carries, and why the full one is missing.
 *  `extSkip`: why the player is no longer asked for its full list (its device's cueSkip), when it is not. */
export function olderListNote(t: Pick<DjTrack, 'cueUnanswered' | 'cueSkipped' | 'cueRefused'>, extSkip?: CueSkip['why']): string {
  const carries = 'hot cues A–C and memory points, without names or colours';
  if (t.cueUnanswered?.includes('ext')) return `The player did not send its full cue list in time, only its older one: ${carries}. Load the track again to ask again.`;
  if (t.cueSkipped?.includes('ext') && extSkip === 'silent') {
    return `This player is no longer asked for its full cue list (no answer on ${CUE_SILENT_TRACKS} tracks in a row), only its older one: ${carries}. Load the track again, or change its media, to ask again.`;
  }
  // the full list was answered with another reply type: about this track only (the next one is asked for it again) [0.40.0]
  if (t.cueRefused?.includes('ext')) return `The player answered “none” to its full cue list for this track and sent its older one: ${carries}.`;
  return `The player sent only its older cue list for this track: ${carries}.`;
}

/** the LOG's line for the cue lists DECK SYNC no longer asks a player for [0.40.0] ('' = none) — silence on several tracks in a
 *  row is the one reason (a list answered with another reply type is asked again for the next track) */
export function cueSkipLine(dev: { player: number; name: string; cueSkip?: readonly CueSkip[] }): string {
  const skip = (dev.cueSkip ?? []).filter((s) => LIST_NAME[s.tier]);
  if (!skip.length) return '';
  return `player ${dev.player}${dev.name ? ` (${dev.name})` : ''} is no longer asked for ${skip.map((s) => LIST_NAME[s.tier]).join(' or ')} (no answer on ${CUE_SILENT_TRACKS} tracks in a row)`
    + ' — its cues come from what it still answers; DECK SYNC asks for every list again after a media change, or for a track loaded again';
}

/** the LOG's line for a deck's cue read that came back short, or was never asked [0.40.0] ('' = read in full, or nothing more
 *  to say) */
export function cueReadLine(d: DjDeck): string {
  const t = d.track;
  const what = `player ${deckLabel(d.player)}'s ${t.title ? `"${t.title}"` : 'track'}`;
  if (cuesNotAsked(t)) return `${what} · ${notAskedWhy()}`;
  if (!cuesRead(t)) return '';
  if (noList(t)) {
    const why = cueReadWhy(t);
    return why ? `${what} · no cue list: ${why}` : '';
  }
  if (t.cueSource === 'ext') return '';
  const from = t.cueSource === 'std' ? 'its older list (hot cues A–C and memory points, no names or colours)' : 'its analysis file';
  if (t.cueUnanswered?.includes('ext')) return `${what} · its full cue list did not come in time — its cues are from ${from}; load the track again to ask again`;
  // the full list answered "none" (another reply type): said once for the track, as the host decided it [0.40.0]
  if (t.cueRefused?.includes('ext')) return `${what} · ${refusedWhy(['ext'])} — its cues are from ${from}`;
  return '';
}

/** '' = this deck's track can be adopted; else why not, as DECK VIEWER's button says it */
export function deckAdoptWhy(d: DjDeck, match: DeckMatch | null, song: { id: string; name: string } | undefined, held: string, playing: boolean): string {
  if (d.mix || isMixPlayer(d.player)) return '';
  if (!match || !song) return 'this track is not in the set list — LINK it to a song in DECK SYNC first';
  const t = d.track;
  if (t.state === 'fetching') return 'the player is still sending the track\'s details';
  if (t.state === 'failed' || t.state === 'unavailable' || t.state === 'none') return `the player's track details could not be read${t.error ? ` (${t.error})` : ''}`;
  if (t.cueState === 'pending') return 'the player is still sending the track\'s cues';
  if (cuesNotAsked(t)) return notAskedWhy();
  if (noList(t)) { const why = cueReadWhy(t); return `the player sent no cue list for this track${why ? `: ${why}` : ` ${NO_LIST}`}`; }
  if (t.cues === 0) return 'rekordbox has no hot cues or memory points on this track';
  if (held) return `${quoted(song.name)} is held back — ${held}`;
  if (playing) return `${quoted(song.name)} is the song that is playing — its cues do not change mid-song; adopt after it, or into the next song`;
  return '';
}

export type AdoptSource = ({ from: 'deck'; player: number } | { from: 'xml' }) & { count: number; cueSource: CueListSource };

/**
 * CUE SHEET's source for the active song `i`: a deck that plays it and has its cues (the followed deck first, then the
 * lowest player number) with the player's full list (ext / anlz) · else the rekordbox XML · else a deck with its older
 * list (std, A–C) · else none, and why.
 */
export function pickAdoptSource(i: number, songs: readonly SongLike[], decks: readonly DjDeck[], matches: Record<number, DeckMatch | null>, following: number): { src: AdoptSource | null; why: string } {
  const song = songs[i];
  if (!song) return { src: null, why: 'no song is loaded' };
  const order = (a: DjDeck, b: DjDeck) => (a.player === following ? -1 : b.player === following ? 1 : a.player - b.player);
  const playing = decks.filter((d) => !d.mix && !isMixPlayer(d.player) && matches[d.player]?.i === i).sort(order);
  const cands = playing.filter((d) => cuesRead(d.track) && d.track.cues !== undefined);
  const full = cands.find((d) => (d.track.cues ?? 0) > 0 && (d.track.cueSource === 'ext' || d.track.cueSource === 'anlz'));
  if (full) return { src: { from: 'deck', player: full.player, count: full.track.cues!, cueSource: full.track.cueSource as CueListSource }, why: '' };
  const xml = cuesFromXml(song.dj).length;
  if (xml) return { src: { from: 'xml', count: xml, cueSource: 'xml' }, why: '' };
  const older = cands.find((d) => (d.track.cues ?? 0) > 0);
  if (older) return { src: { from: 'deck', player: older.player, count: older.track.cues!, cueSource: (older.track.cueSource || 'std') as CueListSource }, why: '' };
  const pending = playing.find((d) => d.track.state === 'fetching' || (d.track.state === 'ok' && d.track.cueState === 'pending'));
  if (pending) return { src: null, why: `player ${pending.player} plays it and is still sending its cues` };
  // a deck whose cues were never asked (StruKture holds no player number now) still plays it: never "no deck plays it" [0.40.0]
  const unasked = playing.find((d) => cuesNotAsked(d.track));
  if (unasked) return { src: null, why: `player ${unasked.player} plays it, but ${notAskedWhy('it')}` };
  const none = cands.find((d) => d.track.cues === 0 && !noList(d.track));
  if (none) return { src: null, why: `player ${none.player} plays it, but rekordbox has no hot cues or memory points on this track` };
  const listless = cands.find((d) => noList(d.track));
  if (listless) {
    const why = cueReadWhy(listless.track);
    return { src: null, why: `player ${listless.player} plays it but sent no cue list${why ? `: ${why}` : ` ${NO_LIST}`}` };
  }
  return { src: null, why: `no deck on the Pro DJ Link network plays ${quoted(song.name)}, and the rekordbox XML has no cues for it — load its track on a player (LINK it in DECK SYNC if it is not matched) or IMPORT REKORDBOX XML in DECK SYNC` };
}
