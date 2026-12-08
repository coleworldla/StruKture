/**
 * DECK HISTORY [0.37.0]: every track the DJ played, as DECK SYNC heard it — on air (or with no mixer to say) and
 * playing for 12 s — with its deck, time, key, tempo and album art, kept on this computer across sessions
 * (`<home>/Deck History/history.json`).
 *
 * KEEP marks a track to keep (AUTO CLEAR and CLEAR leave it); SAVE copies its audio file off the player's USB stick or
 * SD card over the network into `<home>/Saved Tracks`, so the song can be added to a set list and worked on later — for
 * tracks the DJ is happy for you to have. AUTO CLEAR (this device: never, daily, weekly — the default — or monthly)
 * drops what was last heard longer ago than that.
 */
import { create } from 'zustand';
import { invoke, isNative } from '@/bridge/juce';
import { log } from '@/log/log';
import { DECK_HISTORY_AUTO_CLEAR, resolveHome, usePrefs, type DeckHistoryAutoClear } from '@/persist/prefs';
import { fs, join, readJson, writeJson } from '@/persist/fs';
import { useApp } from '@/store/app';
import { artFor, artThumb, useDeckArt } from './deckArt';
import { deckLabel, type DjDeck } from './deckMatch';
import { useDeckSync, type DjSnapshot } from './deckSync';
import { deckSongId } from './deckWave';

export interface DeckHistoryEntry {
  id: string;
  /** first heard on air, last heard (ms since 1970) */
  at: number;
  lastAt: number;
  /** seconds heard on air */
  playedSec: number;
  player: number;
  deck: string;
  title: string;
  artist: string;
  album: string;
  genre: string;
  key: string;
  bpm: number;
  durationSec: number;
  /** where the track came from: the player it was loaded from and its media (2 SD · 3 USB) */
  trackKey: string;
  rekordboxId: number;
  slot: number;
  trackType: number;
  sourcePlayer: number;
  sourceIp: string;
  /** the audio file on the player's media */
  filePath: string;
  /** a small copy of the album art (JPEG data URL) */
  art: string | null;
  /** the set-list song it was matched to */
  songId: string | null;
  kept: boolean;
  /** where SAVE put it on this computer */
  savedPath: string | null;
}

export interface SaveProgress { jobId: number; state: 'queued' | 'running' | 'done' | 'failed' | 'stopped'; done: number; total: number; error: string }

interface HistoryState {
  entries: DeckHistoryEntry[];
  loaded: boolean;
  saving: Record<string, SaveProgress>;
  rev: number;
}

export const useDeckHistory = create<HistoryState>(() => ({ entries: [], loaded: false, saving: {}, rev: 0 }));

/** a track counts as played once it has been heard on air this long */
export const MIN_PLAY_SEC = 12;
const FILE = 'history.json';
const PERIOD_MS: Record<DeckHistoryAutoClear, number> = { never: Infinity, daily: 86_400_000, weekly: 7 * 86_400_000, monthly: 30 * 86_400_000 };

const historyDir = async (): Promise<string> => join(await resolveHome(), 'Deck History');
export const savedTracksDir = async (): Promise<string> => join(await resolveHome(), 'Saved Tracks');

// ---------- keeping it

let saveTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleWrite(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { saveTimer = null; void writeHistory(); }, 2000);
}

export async function writeHistory(): Promise<void> {
  try {
    const dir = await historyDir();
    await fs().mkdir(dir);
    await writeJson(join(dir, FILE), { format: 'strukture-deck-history', version: 1, entries: useDeckHistory.getState().entries });
  } catch (e) { log('warn', 'deck history', `not saved · ${(e as Error).message}`); }
}

function isEntry(e: unknown): e is DeckHistoryEntry {
  const o = e as Partial<DeckHistoryEntry> | null;
  return !!o && typeof o.id === 'string' && typeof o.at === 'number' && typeof o.title === 'string';
}

export async function loadDeckHistory(): Promise<void> {
  try {
    const file = await readJson<{ entries?: unknown[] }>(join(await historyDir(), FILE));
    const loaded = (file?.entries ?? []).filter(isEntry);
    // what was recorded before the file came back stays (a track already playing at start)
    const known = new Set(loaded.map((e) => e.id));
    const merged = [...loaded, ...useDeckHistory.getState().entries.filter((e) => !known.has(e.id))].sort((a, b) => a.at - b.at);
    useDeckHistory.setState((s) => ({ entries: merged, loaded: true, rev: s.rev + 1 }));
    if (autoClear() > 0) scheduleWrite();
  } catch {
    useDeckHistory.setState({ loaded: true });
  }
}

function change(fn: (entries: DeckHistoryEntry[]) => DeckHistoryEntry[]): void {
  useDeckHistory.setState((s) => ({ entries: fn(s.entries), rev: s.rev + 1 }));
  scheduleWrite();
}

// ---------- AUTO CLEAR, CLEAR, KEEP, search

/** Drop what was last heard longer ago than AUTO CLEAR allows (kept tracks stay); how many went. */
export function autoClear(nowMs = Date.now(), every: DeckHistoryAutoClear = usePrefs.getState().deckHistoryAutoClear): number {
  const period = PERIOD_MS[every] ?? Infinity;
  if (!Number.isFinite(period)) return 0;
  const before = useDeckHistory.getState().entries;
  const after = before.filter((e) => e.kept || nowMs - e.lastAt <= period);
  if (after.length === before.length) return 0;
  useDeckHistory.setState((s) => ({ entries: after, rev: s.rev + 1 }));
  log('info', 'deck history', `AUTO CLEAR (${every}) · ${before.length - after.length} track${before.length - after.length === 1 ? '' : 's'} older than a ${every === 'daily' ? 'day' : every === 'weekly' ? 'week' : 'month'}`);
  return before.length - after.length;
}

/** CLEAR: every track but the kept ones (all: those too); how many went. */
export function clearHistory(all = false): number {
  const before = useDeckHistory.getState().entries;
  const after = all ? [] : before.filter((e) => e.kept);
  change(() => after);
  log('info', 'deck history', `cleared ${before.length - after.length} track${before.length - after.length === 1 ? '' : 's'}${!all && after.length ? ` · ${after.length} kept` : ''}`);
  return before.length - after.length;
}

export function setKept(id: string, kept: boolean): void {
  change((list) => list.map((e) => (e.id === id ? { ...e, kept } : e)));
}

export function removeEntry(id: string): void {
  change((list) => list.filter((e) => e.id !== id));
}

/** Every word of the query somewhere in the title, artist, album, genre, key or deck (any case). */
export function searchHistory(entries: readonly DeckHistoryEntry[], query: string): DeckHistoryEntry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...entries];
  return entries.filter((e) => {
    const text = `${e.title} ${e.artist} ${e.album} ${e.genre} ${e.key} ${e.deck}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/** The day a track was played on, as the panel groups them: "2026-10-10". */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** EXPORT: the history as CSV (date, time, deck, artist, title, album, key, BPM, length, heard, kept, saved file). */
export function historyCsv(entries: readonly DeckHistoryEntry[]): string {
  const q = (s: string | number) => `"${String(s).replace(/"/g, '""')}"`;
  const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
  const rows = entries.map((e) => {
    const d = new Date(e.at);
    return [dayOf(e.at), d.toTimeString().slice(0, 8), e.deck, e.artist, e.title, e.album, e.key, e.bpm ? e.bpm.toFixed(2) : '', e.durationSec ? mmss(e.durationSec) : '', mmss(e.playedSec), e.kept ? 'yes' : '', e.savedPath ?? ''].map(q).join(',');
  });
  return ['date,time,deck,artist,title,album,key,bpm,length,heard,kept,saved', ...rows].join('\n') + '\n';
}

export async function exportHistory(entries: readonly DeckHistoryEntry[]): Promise<void> {
  const name = `Deck History ${dayOf(Date.now())}.csv`;
  try { await invoke('saveTextFile', [name, historyCsv(entries), '*.csv']); log('info', 'deck history', `exported ${entries.length} track${entries.length === 1 ? '' : 's'}`); }
  catch (e) { log('warn', 'deck history', `export failed · ${(e as Error).message}`); }
}

// ---------- recording

interface Listening { trackKey: string; heardMs: number; lastMs: number; entryId: string | null }
const listening = new Map<number, Listening>();

const sourceIpOf = (snap: DjSnapshot, d: DjDeck): string =>
  snap.devices?.find((x) => x.player === d.track?.sourcePlayer)?.ip || (d.track?.sourcePlayer === d.player ? d.ip : '') || '';

const keyOf = (d: DjDeck): string => (d.mix?.songId ? `song:${d.mix.songId}` : d.track?.trackKey || (d.track?.rekordboxId ? `${d.player}/${d.track.slot}/${d.track.rekordboxId}` : ''));

/** A history entry for what a deck plays now. */
function entryFor(snap: DjSnapshot, d: DjDeck, nowMs: number): DeckHistoryEntry {
  const songId = deckSongId(d, useDeckSync.getState().matches[d.player]);
  const song = songId ? useApp.getState().songs.find((s) => s.id === songId) : null;
  const t = d.track ?? ({} as DjDeck['track']);
  return {
    id: `${nowMs.toString(36)}-${d.player}-${Math.random().toString(36).slice(2, 7)}`,
    at: nowMs, lastAt: nowMs, playedSec: 0,
    player: d.player, deck: d.mix ? deckLabel(d.player) : `DECK ${d.player}`,
    title: t.title || song?.name || 'Unknown track', artist: t.artist || '', album: t.album || '', genre: t.genre || '', key: t.key || '',
    bpm: t.bpm || d.trackBpm || 0, durationSec: t.durationSec || d.trackLengthSec || song?.dur || 0,
    trackKey: keyOf(d), rekordboxId: t.rekordboxId || 0, slot: t.slot || 0, trackType: t.trackType || 1, sourcePlayer: t.sourcePlayer || 0,
    sourceIp: sourceIpOf(snap, d), filePath: t.filePath || '', art: null, songId: songId ?? null, kept: false, savedPath: null,
  };
}

/** The art for an entry once DECK VIEWER's art store has it (a small copy is kept with the history). */
async function attachArt(id: string, trackKey: string): Promise<void> {
  const url = artFor(trackKey);
  if (!url) return;
  const thumb = await artThumb(url);
  change((list) => list.map((e) => (e.id === id && !e.art ? { ...e, art: thumb } : e)));
}

/** One snapshot: each deck heard on air adds to its track's time; past MIN_PLAY_SEC the track is in the history. */
export function recordSnapshot(snap: DjSnapshot | null, nowMs = Date.now()): void {
  if (!snap) return;
  const decks = snap.decks ?? [];
  for (const d of decks) {
    const key = keyOf(d);
    let l = listening.get(d.player);
    if (!key) { listening.delete(d.player); continue; }
    if (!l || l.trackKey !== key) { l = { trackKey: key, heardMs: 0, lastMs: nowMs, entryId: null }; listening.set(d.player, l); }
    const heard = d.playing && (!!d.mix || !snap.mixerPresent || d.onAir) && (d.seenAgeMs ?? 0) < 2000;
    const dt = Math.max(0, Math.min(2000, nowMs - l.lastMs));
    l.lastMs = nowMs;
    if (!heard) continue;
    l.heardMs += dt;
    if (l.entryId) {
      const id = l.entryId, secs = l.heardMs / 1000;
      useDeckHistory.setState((s) => ({ entries: s.entries.map((e) => (e.id === id ? { ...e, lastAt: nowMs, playedSec: secs } : e)) }));
      if (Math.floor(secs) % 15 === 0) scheduleWrite();
    } else if (l.heardMs >= MIN_PLAY_SEC * 1000) {
      const entry = { ...entryFor(snap, d, nowMs - l.heardMs), lastAt: nowMs, playedSec: l.heardMs / 1000 };
      l.entryId = entry.id;
      change((list) => [...list, entry]);
      autoClear(nowMs);
      log('info', 'deck history', `${entry.deck} · ${entry.artist ? `${entry.artist} — ` : ''}${entry.title}`);
      void attachArt(entry.id, entry.trackKey);
    }
  }
  for (const player of [...listening.keys()]) if (!decks.some((d) => d.player === player)) listening.delete(player);
}

/** The history entry for what a deck plays now — made at once (kept) if the track has not been in long enough yet. */
export function entryForDeck(d: DjDeck): DeckHistoryEntry | null {
  const snap = useDeckSync.getState().snap;
  if (!snap || !keyOf(d)) return null;
  const l = listening.get(d.player);
  const existing = l?.entryId ? useDeckHistory.getState().entries.find((e) => e.id === l.entryId) : null;
  if (existing) return existing;
  const entry = { ...entryFor(snap, d, Date.now()), kept: true };
  if (l) l.entryId = entry.id;
  change((list) => [...list, entry]);
  void attachArt(entry.id, entry.trackKey);
  return entry;
}

// ---------- SAVE: the audio file off the player

interface SaveJob { id: number; title: string; state: SaveProgress['state']; done: number; total: number; path: string; filePath: string; error: string }
let polling: ReturnType<typeof setInterval> | null = null;
const jobEntry = new Map<number, string>();

function pollSaves(): void {
  if (polling) return;
  polling = setInterval(async () => {
    try {
      const r = await invoke<{ ok?: boolean; jobs?: SaveJob[] }>('djLinkSaveStatus', []);
      let active = false;
      for (const job of r?.jobs ?? []) {
        const entryId = jobEntry.get(job.id);
        if (!entryId) continue;
        const prev = useDeckHistory.getState().saving[entryId];
        if (prev?.state === job.state && prev.done === job.done) { if (job.state === 'queued' || job.state === 'running') active = true; continue; }
        useDeckHistory.setState((s) => ({ saving: { ...s.saving, [entryId]: { jobId: job.id, state: job.state, done: job.done, total: job.total, error: job.error } } }));
        if (job.state === 'done') {
          jobEntry.delete(job.id);
          change((list) => list.map((e) => (e.id === entryId ? { ...e, savedPath: job.path, filePath: job.filePath || e.filePath, kept: true } : e)));
          log('info', 'deck history', `saved "${job.title}" → ${job.path}`);
        } else if (job.state === 'failed' || job.state === 'stopped') {
          jobEntry.delete(job.id);
          if (job.state === 'failed') log('warn', 'deck history', `"${job.title}" not saved · ${job.error}`);
        } else active = true;
      }
      if (!active && jobEntry.size === 0 && polling) { clearInterval(polling); polling = null; }
    } catch { if (polling) { clearInterval(polling); polling = null; } }
  }, 400);
}

/** Why an entry cannot be saved over the network ('' when it can). */
export function cannotSave(e: DeckHistoryEntry): string {
  if (!isNative()) return 'saving needs the desktop app';
  if (e.slot !== 2 && e.slot !== 3) return e.slot === 4 ? 'a track from rekordbox on a laptop is not shared by a player' : 'only a track on a USB stick or SD card can be saved';
  if (!e.sourceIp) return 'the player it came from is not known';
  if (!e.rekordboxId && !e.filePath) return 'no track id to ask the player for';
  return '';
}

/** SAVE: copy the entry's audio file off the player into `<home>/Saved Tracks` (the entry is kept). */
export async function saveEntry(id: string): Promise<boolean> {
  const e = useDeckHistory.getState().entries.find((x) => x.id === id);
  if (!e) return false;
  const why = cannotSave(e);
  if (why) { log('warn', 'deck history', `"${e.title}" · ${why}`); return false; }
  const folder = await savedTracksDir();
  const name = e.artist ? `${e.artist} - ${e.title}` : e.title;
  try {
    const r = await invoke<{ ok?: boolean; id?: number; message?: string; error?: string }>('djLinkSaveTrack', [{
      ip: e.sourceIp, sourcePlayer: e.sourcePlayer, slot: e.slot, trackType: e.trackType, rekordboxId: e.rekordboxId, filePath: e.filePath, folder, name, title: e.title,
    }]);
    if (!r?.ok || !r.id) { log('warn', 'deck history', `"${e.title}" not saved · ${r?.message || r?.error || 'the host refused'}`); return false; }
    jobEntry.set(r.id, id);
    useDeckHistory.setState((s) => ({ saving: { ...s.saving, [id]: { jobId: r.id!, state: 'queued', done: 0, total: 0, error: '' } } }));
    setKept(id, true);
    log('info', 'deck history', `saving "${e.title}" from ${e.deck === `DECK ${e.sourcePlayer}` ? e.deck : `player ${e.sourcePlayer}`} → ${folder}`);
    pollSaves();
    return true;
  } catch (err) {
    log('warn', 'deck history', `"${e.title}" not saved · ${(err as Error).message}`);
    return false;
  }
}

export async function cancelSave(id: string): Promise<void> {
  const p = useDeckHistory.getState().saving[id];
  if (p) try { await invoke('djLinkSaveCancel', [p.jobId]); } catch { /* gone */ }
}

/** ADD TO SET LIST: a saved track into the set list (analysed like any added song). */
export async function addSavedToSetList(id: string): Promise<void> {
  const e = useDeckHistory.getState().entries.find((x) => x.id === id);
  if (!e?.savedPath) return;
  const { importSongByPath } = await import('./songs');
  await importSongByPath(e.savedPath);
}

/** test hooks */
export function resetDeckHistoryForTest(): void { listening.clear(); jobEntry.clear(); useDeckHistory.setState({ entries: [], loaded: false, saving: {}, rev: 0 }); }
export { DECK_HISTORY_AUTO_CLEAR };

// the history follows the decks whether or not the panel is open; art that arrives later is attached
useDeckSync.subscribe((s, p) => { if (s.snap !== p.snap) recordSnapshot(s.snap); });
useDeckArt.subscribe(() => {
  for (const e of useDeckHistory.getState().entries) if (!e.art && artFor(e.trackKey)) void attachArt(e.id, e.trackKey);
});
usePrefs.subscribe((s, p) => { if (s.deckHistoryAutoClear !== p.deckHistoryAutoClear && autoClear() > 0) scheduleWrite(); });
