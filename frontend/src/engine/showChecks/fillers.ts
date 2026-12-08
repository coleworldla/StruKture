/**
 * SHOW CHECK › FILLER slots [0.58.0] — a filler that would change nothing on the outputs, a filler's routes gated on
 * the song's beat grid (a filler has no song clock: they stay closed while it runs), and DECK SYNC FOLLOW with FILLER
 * FALLBACK on and no filler to fall back to. The fillers are read with the songs (showCheckContext readFillers).
 */
import type { CheckDef, ShowCtx } from './types';
import { inSetList, nameList, plural, songSubject } from './util';

const fillersOf = (c: ShowCtx) => c.songs.fillers ?? [];

/** SONGS */
export const FILLER_SONGS_CHECKS: CheckDef[] = [
  {
    id: 'filler-empty', area: 'SONGS', title: 'A filler would change nothing', severity: 'warning', reads: ['songs'],
    gate: (c) => fillersOf(c).length > 0,
    run: (c) => {
      const empty = fillersOf(c).filter((f) => !f.routesOn && !f.lanesSending && !f.cueApps.length && !f.moods);
      if (!empty.length) return null;
      const one = empty.length === 1;
      const why = 'start it, then give it routes in ROUTING and loops in KEYFRAMES, or a TRANSPORT CUE or MOODS in its ⋯';
      return {
        title: one ? `${empty[0].name} would change nothing` : `${plural(empty.length, 'filler')} would change nothing`,
        detail: `${nameList(empty.map((f) => f.name), 3)} ${one ? 'has' : 'have'} no route of ${one ? 'its' : 'their'} own, no keyed lane a route reads, no TRANSPORT cue and no MOODS setting — while ${one ? 'it runs' : 'one runs'} only the every-song routes send${empty.some((f) => f.isDefault) ? ', and DECK SYNC falls back to one of them' : ''}. Start ${one ? 'it' : 'each'} and give ${one ? 'it' : 'them'} a look.`,
        subjects: empty.map((f) => songSubject(f, inSetList(f, why))),
        fix: inSetList(empty[0], why),
      };
    },
  },
];

/** ROUTING */
export const FILLER_ROUTING_CHECKS: CheckDef[] = [
  {
    id: 'filler-song-gates', area: 'ROUTING', title: 'A filler\'s gated routes stay closed', severity: 'warning', reads: ['songs', 'routes'],
    gate: (c) => fillersOf(c).some((f) => f.songGates > 0),
    run: (c) => {
      const hit = fillersOf(c).filter((f) => f.songGates > 0);
      if (!hit.length) return null;
      const n = hit.reduce((a, f) => a + f.songGates, 0);
      return {
        detail: `${plural(n, 'route')} of ${nameList(hit.map((f) => f.name), 3)} ${n === 1 ? 'opens' : 'open'} on the song's beat grid (ON·BEAT, ON·BAR, a REPEAT or a MIDI NOTE GATE), and a filler has no song clock: ${n === 1 ? 'it stays' : 'they stay'} closed while the filler runs. Gate on a deck instead (a DECK· source follows its deck's grid), or let the filler's loops make the pulse.`,
        subjects: hit.map((f) => songSubject(f, inSetList(f, 'start it to see its routes in ROUTING'))),
        fix: { label: 'OPEN ROUTING', help: 'Open ROUTING, where the filler\'s routes show while it runs.', show: { panel: 'routing' } },
      };
    },
  },
];

/** DECKS & LIVE */
export const FILLER_DECKS_CHECKS: CheckDef[] = [
  {
    id: 'filler-fallback-none', area: 'DECKS & LIVE', title: 'DECK SYNC has no filler to fall back to', severity: 'info', reads: ['songs', 'settings'],
    gate: (c) => c.native && c.ds.follow && (c.ds.on || c.ds.mix) && c.ds.fillerFallback,
    run: (c) => (fillersOf(c).length ? null : {
      detail: 'FILLER FALLBACK is on, but the set list has no filler: a track that is not in the set list pauses the show. SET LIST › + FILLER makes one — DECK SYNC then starts it on such a track and goes back to the song when a set-list track comes on.',
      fix: { label: 'OPEN DECK SYNC', help: 'Open DECK SYNC, where FOLLOW and FILLER FALLBACK are set.', show: { panel: 'decksync' } },
    }),
  },
];
