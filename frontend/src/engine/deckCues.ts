/**
 * ADOPT CUES [0.40.0] — the DJ's rekordbox hot cues and memory points into a set-list song: from a deck on the Pro DJ Link
 * network (the host reads them from the player's database, djLinkTrackCues) or from the rekordbox XML imported in DECK
 * SYNC. engine/deckCuePlan.ts makes the plan; this module asks the host, refuses what must not happen (the song that is
 * playing, a held-back song, a deck that plays another song, a reply for another track, an adopt already running), writes
 * the cues as one undo step in that song (never switching the active song), and says what it did in the LOG (`cues`) and,
 * when there is something to look at, in CUE SHEET's note line.
 */
import { hasNativeFunction, invoke, isNative } from '@/bridge/juce';
import { useApp } from '@/store/app';
import { log } from '@/log/log';
import { fmt } from '@/time/smpte';
import { cueSigOf, E, songDataFor, type Cue } from './state';
import { runUndoTransaction } from './notes';
import { newParamId } from './parameterGroups';
import { useProject } from './projectStore';
import { heldBackFor, heldBackWhy, scheduleSongRecordWrite } from './libraryStore';
import { bumpCues, cueNumbers, deptName, isPlayingSong, keepExportLinks, lightactTriggerTwins, renumberNote, setCueNote } from './cues';
import { deckSyncConfig, useDeckSync } from './deckSync';
import { isMixPlayer } from './deckMatch';
import { cueReadWhy, cuesFromReply, cuesFromXml, cuesNotAsked, FULL_SCOPE, notAskedWhy, pickAdoptSource, planAdopt, scopeFromReply, STD_STEP_MS, type AdoptPlan, type AdoptScope, type CueListSource, type DeckCue } from './deckCuePlan';
import type { CueTier } from './deckMatch';

type ReplySource = 'ext' | 'std' | 'anlz';
interface TrackCuesReply {
  ok?: boolean; message?: string; player?: number; key?: string; state?: string; cueState?: string; source?: string; scope?: unknown; cues?: unknown;
  /** what the read left out and why it may be short [0.40.0]; refused: the lists the player answered "none" to */
  skipped?: unknown; unanswered?: unknown; refused?: unknown; error?: unknown;
}
const tiersOf = (v: unknown): CueTier[] => (Array.isArray(v) ? v.filter((x): x is CueTier => x === 'ext' || x === 'std' || x === 'anlz') : []);

/** One player's track's rekordbox cues, as the host read them from the player; an error says why not, in plain words. */
export async function fetchDeckCues(player: number, trackKey: string): Promise<{ cues: DeckCue[]; source: ReplySource; scope: AdoptScope } | { error: string }> {
  if (!isNative()) return { error: 'the decks need the desktop app' };
  const older = 'this StruKture cannot read cues from the players (its host is older than this page)';
  if (!hasNativeFunction('djLinkTrackCues')) return { error: older };
  let r: TrackCuesReply | null;
  try { r = await invoke<TrackCuesReply>('djLinkTrackCues', [player]); } catch { return { error: older }; }
  if (!r || !r.ok) return { error: r?.message || `player ${player} is not on the network` };
  if (r.key !== trackKey) return { error: `player ${player} loaded another track while its cues were read — try again` };
  if (r.state === 'fetching') return { error: `player ${player} is still sending the track's details — try again in a moment` };
  if (r.cueState === 'pending') return { error: `player ${player} is still sending the track's cues — try again in a moment` };
  // never asked (StruKture held no player number, or TRACK DETAILS was off, when they were due): not "sent no cue list" — a
  // track that still holds the list of an earlier read (its re-read dropped) gives that list [0.40.0]
  if (cuesNotAsked({ state: r.state, cueState: r.cueState, cueSource: r.source })) return { error: notAskedWhy(`player ${player}`) };
  if (r.source !== 'ext' && r.source !== 'std' && r.source !== 'anlz') {
    // a read that got no list says why when the host knows: it failed, a list did not come in time, lists no longer asked,
    // lists the player answered "none" to [0.40.0]
    const why = cueReadWhy({ cueError: typeof r.error === 'string' ? r.error : '', cueUnanswered: tiersOf(r.unanswered), cueSkipped: tiersOf(r.skipped), cueRefused: tiersOf(r.refused) });
    return { error: `player ${player} sent no cue list for this track${why ? `: ${why}` : ''}` };
  }
  const scope = scopeFromReply(r.scope);
  // the older list's times are half-frames: a cue within that rounding of where it was has not moved (deckCuePlan planAdopt)
  return { cues: cuesFromReply(r.cues), source: r.source, scope: r.source === 'std' && scope.stepMs == null ? { ...scope, stepMs: STD_STEP_MS } : scope };
}

/** CUE SHEET's source for song `i` (the active one): the decks DECK SYNC sees, else the rekordbox XML. */
export function adoptSourceFor(i: number): ReturnType<typeof pickAdoptSource> {
  const D = useDeckSync.getState();
  return pickAdoptSource(i, useApp.getState().songs, D.snap?.decks ?? [], D.matches, D.following);
}

/**
 * CUE SHEET's button subscribes with this primitive [0.40.0]: 'deck:2:k9:9:ext' · 'xml:12' · 'none:<why>' — it changes
 * only when the source or the reason does, so a DECK SYNC poll (every 40-150 ms, positions only) never re-renders it.
 */
export function adoptKey(s: ReturnType<typeof useDeckSync.getState>, i: number): string {
  const r = pickAdoptSource(i, useApp.getState().songs, s.snap?.decks ?? [], s.matches, s.following);
  if (!r.src) return `none:${r.why}`;
  if (r.src.from === 'xml') return `xml:${r.src.count}`;
  const p = r.src.player;
  const d = s.snap?.decks.find((x) => x.player === p);
  return `deck:${p}:${d?.track.trackKey ?? ''}:${r.src.count}:${r.src.cueSource}`;
}

export type AdoptFrom = { from: 'deck'; player: number } | { from: 'xml' };
export interface AdoptOk { ok: true; songId: string; song: string; active: boolean; from: 'deck' | 'xml'; player?: number; cueSource: CueListSource; plan: AdoptPlan; changed: boolean; line: string }

const adopting = new Set<string>();
const n1 = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** the LOG's "what happened" parts of a plan, non-zero only */
function partsOf(plan: AdoptPlan): string[] {
  const gone = plan.partial ? 'not in this source' : 'no longer in rekordbox';
  const p: string[] = [];
  if (plan.added) p.push(`${plan.added} added`);
  if (plan.updated) p.push(`${plan.updated} updated`);
  if (plan.unchanged) p.push(`${plan.unchanged} already there`);
  if (plan.removed) p.push(`${plan.removed} removed (${gone})`);
  if (plan.kept) p.push(`${plan.kept} kept though ${gone} (you gave ${n1(plan.kept, 'it', 'them')} a name, department or notes)`);
  if (plan.held) p.push(`${plan.held} held where you placed ${n1(plan.held, 'it', 'them')} (rekordbox moved or renamed ${n1(plan.held, 'it', 'them')} — CUE SHEET's note says where)`);
  if (plan.dropped) p.push(`${plan.dropped} left out (outside the song)`);
  if (plan.skipped) p.push(`${plan.skipped} left out (the same cue twice)`);
  return p;
}

/**
 * Adopt a source's rekordbox cues into the set-list song `songId` — any song of the set, not only the active one; never
 * the song that is playing (unless a model says whilePlaying). One undo step in that song, one LOG line.
 */
export async function adoptCues(songId: string, src: AdoptFrom, via: 'panel' | 'mcp' = 'panel', opts: { whilePlaying?: boolean } = {}): Promise<AdoptOk | { ok: false; why: string }> {
  const tag = via === 'mcp' ? ' (mcp)' : '';
  const refuse = (why: string): { ok: false; why: string } => { log('warn', 'cues', `ADOPT CUES · nothing adopted — ${why}${tag}`); return { ok: false, why }; };
  const songNow = () => useApp.getState().songs.find((s) => s.id === songId);
  const song0 = songNow();
  if (!song0) return refuse('no such song in the set list');
  const name = song0.name;
  if (adopting.has(songId)) return refuse(`ADOPT CUES is already running for "${name}"`);
  // what stops an adopt into this song — asked again once the player has answered: the song may have started meanwhile
  const blocked = (): string => {
    const held = heldBackFor(songId);
    if (held.length) return `"${name}" is held back — ${heldBackWhy(held)}`;
    if (isPlayingSong(songId) && !opts.whilePlaying) return `"${name}" is the song that is playing — its cues do not change mid-song; adopt after it, or into the next song`;
    return '';
  };
  const first = blocked();
  if (first) return refuse(first);
  adopting.add(songId);
  try {
    let incoming: DeckCue[];
    let scope: AdoptScope;
    let cueSource: CueListSource;
    let source: string;
    let durSec: number | null;
    if (src.from === 'deck') {
      const p = src.player;
      const D = useDeckSync.getState();
      const d = D.snap?.decks.find((x) => x.player === p);
      if (!d) return refuse(`player ${p} is not on the network`);
      if (d.mix || isMixPlayer(p)) return refuse('the decks MIX hears have no rekordbox cues');
      const match = D.matches[p] ?? null;
      const current = match ? useApp.getState().songs[match.i] : undefined;
      if (!current || current.id !== songId) {
        return refuse(`player ${p} plays ${current ? `"${current.name}"` : 'a track that is not in the set list'}, not "${name}" — LINK the deck to "${name}" in DECK SYNC first`);
      }
      const trackKey = d.track.trackKey ?? '';
      const title = d.track.title;
      const got = await fetchDeckCues(p, trackKey);
      if ('error' in got) return refuse(got.error);
      if (!got.cues.length) return refuse('rekordbox has no hot cues or memory points on this track');
      incoming = got.cues; scope = got.scope; cueSource = got.source;
      source = `player ${p}'s ${title ? `"${title}"` : 'track'}${got.source === 'std' ? ' (its older cue list: hot cues A–C and memory points, no names or colours)' : got.source === 'anlz' ? ' (from the track\'s analysis file)' : ''}`;
      const song = songNow();
      if (!song) return refuse('no such song in the set list');
      const again = blocked();
      if (again) return refuse(again);
      durSec = song.dur ?? songDataFor(songId).analysis?.dur ?? (d.track.durationSec || null);
    } else {
      const dj = song0.dj;
      incoming = cuesFromXml(dj);
      scope = FULL_SCOPE; cueSource = 'xml'; source = 'the rekordbox XML';
      if (!incoming.length) return refuse(dj ? 'the rekordbox XML has no cues for this track' : `"${name}" is not linked to the rekordbox XML — IMPORT REKORDBOX XML in DECK SYNC first`);
      durSec = song0.dur ?? songDataFor(songId).analysis?.dur ?? dj?.durationSec ?? null;
    }

    const id = songId;
    const read = (): Cue[] => songDataFor(id).cues;
    const before = cueNumbers(read());
    const trimMs = deckSyncConfig().trimMs;
    const plan = planAdopt(read(), incoming, { trimMs, durSec, newId: () => newParamId('cue'), scope });

    // one undo step, in that song only (the resolumeTimeline edit pattern)
    const sig = () => JSON.stringify([...read()].sort((a, b) => a.t - b.t || (a.id < b.id ? -1 : 1)).map(cueSigOf));
    const write = (list: Cue[]) => {
      const d = songDataFor(id);
      d.cues = list;
      if (id === E.songId) { E.cues = list; if (E.cueSel && !list.some((c) => c.id === E.cueSel)) E.cueSel = null; }
    };
    let committed = false;
    const notify = () => { bumpCues(); scheduleSongRecordWrite(id); };
    const previous = useProject.getState();
    const result = runUndoTransaction({
      label: `ADOPT CUES · "${name}"`, songIds: [id], capture: () => JSON.parse(JSON.stringify(read())) as Cue[], signature: sig,
      // (a REAPER export since keeps the numbers it gave the cues: it took no step of its own)
      restore: (saved) => { write(keepExportLinks(JSON.parse(JSON.stringify(saved)) as Cue[], read())); if (committed) notify(); }, apply: () => write(plan.cues),
    });
    if (result.error) return refuse(result.error);
    if (result.changed) {
      committed = true;
      const app = useApp.getState();
      plan.removedIds.forEach((rid) => app.closeCueCard(rid));
      notify();
    } else if (useProject.getState().savedAt === previous.savedAt) useProject.setState({ dirty: previous.dirty, rev: previous.rev });

    // the LOG line, and CUE SHEET's note when there is something to look at
    const active = id === E.songId;
    const twins = lightactTriggerTwins(id, plan.moved);
    const renum = result.changed ? renumberNote(before, cueNumbers(read())) : '';
    const parts = partsOf(plan);
    const trim = trimMs ? ` · TRIM ${trimMs > 0 ? '+' : ''}${trimMs} ms` : '';
    // the colour bytes of the player's list are read where the public notes on its format put them — the layout the host
    // parses (ProDjLinkDbClient.cpp) matches Deep Symmetry's beat-link CueList.parseNxs2Entries (colour code at 0x4e + the
    // comment's length, then R, G, B) and crate-digger's rekordbox_anlz.ksy (PCO2 / PCP2: 0x2c + the comment's length) —
    // but no player's reply has been captured yet (spec 0.40.0 Q3): the LOG says so. The rekordbox XML's are rekordbox's own.
    const colours = src.from === 'deck' && scope.colours && incoming.some((c) => c.color) ? ' · colours read from the player — they may need checking against its screen' : '';
    const notActive = active ? '' : ` · in "${name}" — load it to see them in CUE SHEET`;
    let line: string;
    if (!result.changed && !plan.held) {
      const what = plan.taken ? `nothing changed — the song already has these ${plan.taken} cue${n1(plan.taken, '', 's')}` : `nothing changed — ${parts.join(', ') || 'no cue to take'}`;
      line = `ADOPT CUES · "${name}" ← ${source} · ${what}${notActive}`;
    } else line = `ADOPT CUES · "${name}" ← ${source} · ${parts.join(', ')}${trim}${colours}${notActive}${renum ? ` · ${renum}` : ''}`;
    log(plan.held || twins.length ? 'warn' : 'info', 'cues', `${line}${tag}`);
    if (plan.held || twins.length || renum) {
      const heldLines = plan.heldList.map((h) => `${deptName(h.dept)} · "${h.name}" kept at ${fmt(h.t)} — rekordbox now has ${h.what}${h.newName !== h.name ? ` ("${h.newName}")` : ''} at ${fmt(h.newT)}`);
      setCueNote({ songId: id, text: line, warn: plan.held > 0 || twins.length > 0, lines: [...heldLines, ...twins, ...(renum ? [renum] : [])] });
    }
    return { ok: true, songId: id, song: name, active, from: src.from, ...(src.from === 'deck' && { player: src.player }), cueSource, plan, changed: result.changed, line };
  } finally {
    adopting.delete(songId);
  }
}

/** test hook: forget an adopt left running by a test that never let it finish */
export function resetDeckCuesForTest(): void { adopting.clear(); }
