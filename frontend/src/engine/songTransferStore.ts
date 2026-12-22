/**
 * TRANSFER WORK FROM ANOTHER SONG… — the dialog's state and the actions behind its buttons [0.22.9].
 *
 * The rules live in the pure modules (songAlign measures where the two recordings line up,
 * songTransfer turns that into the new song's lanes); this file gets the audio in front of them,
 * keeps what the user picked, and applies the plan to the song that is open — in one undo step.
 */
import { create } from 'zustand';
import AlignWorker from './songAlign.worker?worker&inline';
import { E, songDataFor, type KfTrack } from './state';
import { useApp } from '@/store/app';
import { bumpKeyframes } from './keyframes';
import { pushUndo } from './notes';
import { bumpCues } from './cues';
import { newParamId } from './parameterGroups';
import { carryKfGroups, refuseLocked } from './kfGroups';
import { loadSongAudio } from './songs';
import { applyTempoMap, beatToSeconds, secondsToBeat } from './tempoMap';
import { measureAlignment, type Alignment } from './songAlign';
import type { AlignMessage, AlignRequest } from './songAlign.worker';
import { planTransfer, SAME_INSTANT_SECONDS, type TransferPlan, type TransferSide } from './songTransfer';
import { markProjectDirty } from './projectStore';
import { markDirty } from './tick';
import { log } from '@/log/log';

export interface TransferUiState {
  open: boolean;
  /** the song the work comes from */
  sourceId: string | null;
  /** the song it was lined up for: the work goes into that one, never into another made active since [0.64.0] */
  targetId: string | null;
  busy: '' | 'audio' | 'measuring' | 'applying';
  error: string;
  alignment: Alignment | null;
  /** an offset typed by the user, seconds — it is still checked against the audio */
  manual: number | null;
  /** source lane ids that travel */
  lanes: string[];
  takeTempoMap: boolean;
  takeCues: boolean;
  plan: TransferPlan | null;
  done: { lanes: number; keys: number; from: string } | null;
  rev: number;
}

const INITIAL: TransferUiState = { open: false, sourceId: null, targetId: null, busy: '', error: '', alignment: null, manual: null, lanes: [], takeTempoMap: true, takeCues: false, plan: null, done: null, rev: 0 };

export const useSongTransfer = create<TransferUiState>(() => ({ ...INITIAL }));
const set = (patch: Partial<TransferUiState>) => useSongTransfer.setState((s) => ({ ...patch, rev: s.rev + 1 }));

/** Tests and the dev page put a measurement in place of the worker. */
let measure: (req: AlignRequest) => Promise<Alignment> = measureInWorker;
export function setAlignRunner(fn: ((req: AlignRequest) => Promise<Alignment>) | null): void { measure = fn ?? measureInWorker; }

function measureInWorker(request: AlignRequest): Promise<Alignment> {
  return new Promise((resolve, reject) => {
    let worker: Worker;
    try { worker = new AlignWorker({ name: 'strukture-song-align' }); } catch { resolve(measureAlignment(request)); return; }
    const stop = () => worker.terminate();
    worker.onerror = (e) => { stop(); reject(new Error(e.message || 'The alignment worker failed.')); };
    worker.onmessage = (event: MessageEvent<AlignMessage>) => {
      const m = event.data;
      stop();
      if (m.type === 'result') resolve(m.alignment); else reject(new Error(m.message));
    };
    worker.postMessage(request);
  });
}

/** Letters and digits of a song's name, without the timecode tail: FATHOM_TC_01450000 → fathom. */
const key = (name: string) => name.toLowerCase().replace(/[_\s-]*tc[_\s-]*\d{6,8}.*$/i, '').replace(/[^a-z0-9]+/g, '');

/** How much two song names agree from the front — a re-cut keeps the name and adds to it. */
export function nameAffinity(a: string, b: string): number {
  const x = key(a), y = key(b);
  if (!x || !y) return 0;
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i++;
  return i;
}

/** The songs the work could come from: anything in the set list with lanes, but not this song. */
export function transferSources(): { id: string; name: string; lanes: number; keys: number }[] {
  return useApp.getState().songs
    .filter((s) => s.id !== E.songId)
    .map((s) => { const d = songDataFor(s.id); return { id: s.id, name: s.name, lanes: d.kfTracks.length, keys: d.kfTracks.reduce((n, t) => n + t.keys.length, 0) }; })
    .filter((s) => s.keys > 0);
}

/** The one a re-cut most likely came from: the closest name, when nothing else is as close. */
export function bestSource(): string | null {
  const here = useApp.getState().songs.find((s) => s.id === E.songId)?.name ?? '';
  const scored = transferSources().map((s) => ({ ...s, score: nameAffinity(here, s.name) })).sort((a, b) => b.score - a.score);
  if (!scored.length || scored[0].score < 4) return null;
  return scored.length === 1 || scored[0].score > scored[1].score ? scored[0].id : null;
}

function sideOf(id: string): TransferSide | null {
  const song = useApp.getState().songs.find((s) => s.id === id);
  if (!song) return null;
  const active = id === E.songId;
  const d = songDataFor(id);
  const A = active ? E.A ?? d.analysis : d.analysis;
  const beatDur = A?.beatDur ?? (song.bpm ? 60 / song.bpm : 0.5);
  return {
    name: song.name,
    timing: { beatDur, tempoMap: (active ? A?.tempoMap : d.tempoMap) ?? d.tempoMap },
    duration: A?.dur ?? song.dur ?? 0,
    tracks: active ? E.kfTracks : d.kfTracks,
    groups: active ? E.paramGroups : d.paramGroups,
    profiles: d.notchProfiles ?? [],
    cues: active ? E.cues : d.cues,
  };
}

function audioOf(id: string): { pcm: Float32Array | null; curve: Float32Array | null; sampleRate: number; duration: number } {
  const d = songDataFor(id);
  const A = id === E.songId ? E.A ?? d.analysis : d.analysis;
  const buffer = d.buffer;
  return {
    pcm: buffer ? buffer.getChannelData(0) : null,
    curve: A?.flux ?? null,
    sampleRate: buffer?.sampleRate ?? A?.sr ?? 48000,
    duration: A?.dur ?? buffer?.duration ?? 0,
  };
}

export function openTransfer(): void {
  set({ ...INITIAL, open: true, rev: useSongTransfer.getState().rev });
  const id = bestSource();
  if (id) void chooseSource(id);
}
export function closeTransfer(): void { set({ open: false }); }

/** Pick the song to take the work from, then line the two recordings up. */
export function chooseSource(id: string): Promise<void> {
  const side = sideOf(id);
  set({ sourceId: id, alignment: null, plan: null, manual: null, error: '', done: null, lanes: side ? side.tracks.filter((t) => t.keys.length || t.name.trim()).map((t) => t.id) : [] });
  return align();
}

/** the newest measurement asked for: an older one that ends after it says nothing */
let measuring = 0;

/** Measure again — after a manual offset, or when the audio has since been decoded, or for another open song. */
export async function align(): Promise<void> {
  const s = useSongTransfer.getState();
  const id = s.sourceId;
  const into = E.songId;
  if (!id || !into) return;
  const turn = ++measuring;
  set({ targetId: into });
  const songs = useApp.getState().songs;
  const i = songs.findIndex((x) => x.id === id);
  try {
    if (!songDataFor(id).buffer && i >= 0) { set({ busy: 'audio' }); await loadSongAudio(i); }
    if (turn !== measuring) return;
    set({ busy: 'measuring', error: '' });
    const source = audioOf(id);
    const target = audioOf(into);
    if (!source.curve || !target.curve) throw new Error('Both songs have to be analysed before they can be lined up.');
    const request: AlignRequest = { type: 'align', source, target, ...(s.manual !== null ? { guess: s.manual } : {}) };
    const alignment = await measure(request);
    if (turn !== measuring) return;
    set({ alignment, busy: '' });
    replan();
    log('info', 'keyframes', `transfer · ${songs.find((x) => x.id === id)?.name ?? id} → ${songs.find((x) => x.id === into)?.name ?? ''} · ${alignment.note}`);
  } catch (e) {
    if (turn !== measuring) return;
    set({ busy: '', error: (e as Error).message, alignment: null, plan: null });
  }
}

/**
 * Another song became the active one while the dialog is open (TC FOLLOW, DECK SYNC, a click): the plan was made for the
 * one before, so it is measured again for this one. True when it was so.
 */
export function followActiveSong(): boolean {
  const s = useSongTransfer.getState();
  if (!s.open || !s.targetId || !E.songId || s.targetId === E.songId || s.busy === 'applying') return false;
  measuring++;
  // (the song the work came from is the open one now: another has to be picked)
  if (s.sourceId === E.songId) set({ sourceId: null, targetId: null, alignment: null, plan: null, manual: null, lanes: [], busy: '', error: '', done: null });
  else { set({ alignment: null, plan: null, manual: null, busy: '', error: '', done: null }); void align(); }
  return true;
}

/** An offset the user typed: it replaces the coarse pass, and the windows still check it. */
export function setManualOffset(seconds: number | null): Promise<void> {
  set({ manual: seconds });
  return align();
}

export function toggleLane(trackId: string, on: boolean): void {
  const s = useSongTransfer.getState();
  set({ lanes: on ? [...new Set([...s.lanes, trackId])] : s.lanes.filter((x) => x !== trackId) });
  replan();
}
export function setTransferOption(patch: Partial<Pick<TransferUiState, 'takeTempoMap' | 'takeCues'>>): void {
  set(patch);
  replan();
}

/** What the transfer would do, recomputed whenever anything it depends on changes. */
function replan(): void {
  const s = useSongTransfer.getState();
  const source = s.sourceId ? sideOf(s.sourceId) : null;
  const target = s.targetId && s.targetId === E.songId ? sideOf(s.targetId) : null;
  if (!source || !target || !s.alignment) { set({ plan: null }); return; }
  try {
    set({ plan: planTransfer(source, target, { offset: s.alignment.offset, trackIds: s.lanes, takeTempoMap: s.takeTempoMap, takeCues: s.takeCues, newId: newParamId }), error: '' });
  } catch (e) {
    set({ plan: null, error: (e as Error).message });
  }
}

/**
 * Put the plan into the song that is open: one undo step, the tempo map first (so the lanes the
 * song already had keep their own times), then the lanes, the parameters and the cues.
 */
export function applyTransfer(): void {
  if (followActiveSong()) { log('warn', 'keyframes', 'transfer · nothing written — another song is open now; it is lined up again for that one'); return; }
  // both songs as they are now: lanes edited since it was planned go as they are, none is lost
  replan();
  const s = useSongTransfer.getState();
  const plan = s.plan;
  const sourceName = s.sourceId ? useApp.getState().songs.find((x) => x.id === s.sourceId)?.name ?? '' : '';
  if (!plan || !E.songId || !plan.lanes.length) return;
  // a lane it would replace that sits in a LOCKED KEYFRAMES group [0.49.0]: nothing is transferred (the LOG names it)
  if (refuseLocked(plan.lanes.filter((l) => l.replaced).map((l) => l.targetTrackId), 'TRANSFER WORK')) { set({ error: 'a lane it would replace sits in a LOCKED KEYFRAMES group — unlock it first' }); return; }
  set({ busy: 'applying', error: '' });
  try {
    pushUndo();
    const A = E.A;
    if (plan.tempoMap && A) {
      const old = { beatDur: A.beatDur, tempoMap: A.tempoMap };
      applyTempoMap(A, plan.tempoMap);
      // the song's own notes and lanes keep the times they were made at, exactly as the BPM editor does
      for (const n of E.notes) {
        const start = secondsToBeat(A, beatToSeconds(old, n.start));
        n.dur = secondsToBeat(A, beatToSeconds(old, n.start + n.dur)) - start;
        n.start = start;
      }
      const arriving = new Set(plan.lanes.map((l) => l.targetTrackId));
      for (const tr of E.kfTracks) if (!arriving.has(tr.id)) for (const k of tr.keys) k[0] = secondsToBeat(A, beatToSeconds(old, k[0]));
      songDataFor(E.songId).tempoMap = plan.tempoMap.map((r) => ({ ...r }));
    }
    const d = songDataFor(E.songId);
    E.kfTracks = plan.tracks as KfTrack[];
    d.kfTracks = E.kfTracks;
    E.paramGroups = plan.groups;
    d.paramGroups = plan.groups;
    // KEYFRAMES groups [0.49.0]: the groups a new lane arrives in (and every group above them) come from the other song
    // once, by id — a group this song already has stays as it is here
    if (s.sourceId) {
      const kept = carryKfGroups(E.kfGroups, songDataFor(s.sourceId).kfGroups ?? [], E.kfTracks);
      if (kept !== E.kfGroups) { E.kfGroups = kept; d.kfGroups = kept; }
    }
    d.notchProfiles = plan.profiles;
    if (s.takeCues) { E.cues = plan.cues; d.cues = plan.cues; bumpCues(); }
    bumpKeyframes();
    markProjectDirty('song');
    markDirty();
    const past = plan.lanes.reduce((n, l) => n + l.pastEnd, 0);
    const before = plan.lanes.reduce((n, l) => n + l.droppedBefore, 0);
    // what they became: the rest of the segment each lane was in, from 0 — one key a lane, or a few where an ease was laid again
    const head = plan.lanes.reduce((n, l) => n + (l.droppedBefore ? l.headKeys : 0), 0);
    const relaid = plan.lanes.filter((l) => l.droppedBefore && l.headKeys > 1).length;
    const became = !head ? 'the key after them lands on 0'
      : `the rest of the segment they were in plays from 0 (${head} key${head === 1 ? '' : 's'}${relaid ? ` — ${relaid === 1 ? 'an ease' : `${relaid} eases`} laid again` : ''})`;
    log('info', 'keyframes', `transfer · ${plan.lanes.length} lane${plan.lanes.length === 1 ? '' : 's'} · ${plan.keys} keys from ${sourceName}, ${Math.abs(plan.cutSeconds) < SAME_INSTANT_SECONDS ? 'at the same times' : `moved by ${plan.cutSeconds.toFixed(3)} s`}${before ? ` · ${before} key${before === 1 ? '' : 's'} lived before the new start: ${became}` : ''}${past ? ` · ${past} past the end` : ''}${plan.tempoMap ? ' · the tempo map came too' : ''}`);
    set({ busy: '', done: { lanes: plan.lanes.length, keys: plan.keys, from: sourceName } });
  } catch (e) {
    set({ busy: '', error: (e as Error).message });
  }
}
