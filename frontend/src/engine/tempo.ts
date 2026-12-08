import { create } from 'zustand';
import { E, songDataFor } from './state';
import { applyTempoMap, makeBeatToSeconds, makeSecondsToBeat, validateTempoMap, type TempoRange } from './tempoMap';
import { bumpNotes, pushUndo } from './notes';
import { bumpKeyframes } from './keyframes';
import { useApp } from '@/store/app';
import { log, logRepeat } from '@/log/log';
import { activeFillerEntry, fillerHasNoGrid } from './fillers';

/**
 * FILLER [0.58.0]: why the beat grid takes no edit now — a filler is the active entry (running, or stopped by PANIC): its
 * tempo is the BPM in its ⋯ and the live beat, not a grid. Null for a song. Every grid edit asks: BPM / BEAT GRID and the
 * BPM strips that open it, WAVEFORM's ◂ ▸ / ALIGN KICK / ON GRID, the MCP's grid tools.
 */
export function fillerGridRefusal(): string | null {
  const f = activeFillerEntry();
  return f ? fillerHasNoGrid(f.song.name) : null;
}

export const useTempo = create<{ rev: number; open: boolean; songId: string | null; requestedTime?: number; requestRev: number }>(() => ({ rev: 0, open: false, songId: null, requestRev: 0 }));
export function openTempoEditor(at?: number): void {
  const why = fillerGridRefusal();
  if (why) { logRepeat('info', 'tempo', 'filler-grid', why); return; }
  if (!E.A || !E.songId) return;
  useTempo.setState((s) => ({ open: true, songId: E.songId, requestedTime: at, requestRev: s.requestRev + 1 }));
}
export function closeTempoEditor(): void { useTempo.setState({ open: false }); }
export function refreshTempo(): void {
  useTempo.setState((s) => ({ rev: s.rev + 1 }));
  useApp.getState().bumpAnalysis();
}

/**
 * Keep authored note endpoints and key times on the audio when correcting the grid. Every endpoint and key goes
 * old beat → seconds → new beat on two clocks built once (makeBeatToSeconds on the map it had, makeSecondsToBeat on
 * the new one): the numbers beatToSeconds and secondsToBeat give, found by bisection — each walked the map from its
 * start, and a 200k-key lane on a 200-range map took a third of a second.
 */
export function setSongTempoMap(ranges: TempoRange[], opts: { label?: string; keepView?: boolean; log?: string } = {}): void {
  const why = fillerGridRefusal();
  if (why) throw new Error(why);
  const A = E.A;
  if (!A || !E.songId) throw new Error('Load and analyse a song first.');
  const map = validateTempoMap(ranges, A.dur);
  pushUndo(opts.label ? { label: opts.label } : {});
  retimeActiveSong(map, opts);
  log('info', 'tempo', opts.log ?? `updated ${map.length} BPM range${map.length === 1 ? '' : 's'} · note and key times preserved`);
}

/**
 * setSongTempoMap's change without its undo step or LOG line [0.53.0]: the active song takes a validated map, its notes
 * and keys staying on the audio — for an edit that took its own step first (an Ableton Live Set import).
 */
export function retimeActiveSong(map: TempoRange[], opts: { keepView?: boolean } = {}): void {
  const A = E.A;
  if (!A || !E.songId) throw new Error('Load and analyse a song first.');
  const old = { beatDur: A.beatDur, tempoMap: A.tempoMap };
  applyTempoMap(A, map);
  const toSeconds = makeBeatToSeconds(old), toBeat = makeSecondsToBeat(A);
  for (const n of E.notes) {
    const start = toBeat(toSeconds(n.start));
    const end = toBeat(toSeconds(n.start + n.dur));
    n.start = start; n.dur = end - start;
  }
  for (const tr of E.kfTracks) for (const k of tr.keys) k[0] = toBeat(toSeconds(k[0]));
  songDataFor(E.songId).tempoMap = map.map((r) => ({ ...r }));
  // a grid nudge keeps the view where it is (keepView); a new grid starts SIGNAL NOTES and KEYFRAMES at the song's start
  if (!opts.keepView) { E.snOff = 0; E.kfOff = 0; }
  bumpNotes(); bumpKeyframes(); refreshTempo();
}
