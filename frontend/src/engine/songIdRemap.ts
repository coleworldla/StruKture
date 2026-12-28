/**
 * A song's id changes when its audio is relinked (Set list › Relink audio…) or when a project opens and migrates a
 * stored id to the file's fingerprint. The song's own engine data moves with renameSongData (or is built under the
 * new id by the load); everything else that names the song by id follows here, in one place for both paths. Saved
 * with the project: SONG routes (Mapping.songId), the transport apps' per-song maps (songValues / songCues / songAddr / songTimelines)
 * and what CREATE NOTCH PROJECT has sent (Settings.notchOsc). Left behind, a SONG route belonged to no song in the set —
 * ROUTING lists only the routes active for the current song, so it vanished without a trace. For this session: the
 * song's undo / redo steps, its LYRICS hint, its AS lane capture, its LIGHTACT BRIDGE session (and whether EXPORT ALL
 * skips it), and the TEMPO editor or TRANSFER WORK dialog open on it. (On a project load the undo history is already
 * cleared and the rest is the previous project's, so there it is the saved ones that move.)
 */
import { setMappings, useRouting, type Mapping } from './routing';
import { markProjectDirty } from './projectStore';
import { renameSongHistory } from './notes';
import { useLyrics } from './lyrics';
import { renameLaneCaptures } from './laneCapture';
import { useLightAct } from './lightactStore';
import { useTempo } from './tempo';
import { useSongTransfer } from './songTransferStore';
import { useSettings } from '@/settings/settings';
import type { TransportApp } from '@/settings/transportPresets';
import { log } from '@/log/log';

/**
 * A per-song record with its keys renamed by `ids` in one pass (a chain a → b, b → c moves both, nothing is moved
 * twice). A renamed song's entry wins over a stale one already sitting under its new id. `undefined` = nothing moved.
 */
function remapKeys<T>(rec: Record<string, T> | undefined, ids: ReadonlyMap<string, string>): Record<string, T> | undefined {
  if (!rec || !Object.keys(rec).some((k) => ids.has(k))) return undefined;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) if (!ids.has(k)) out[k] = v;
  for (const [k, v] of Object.entries(rec)) if (ids.has(k)) out[ids.get(k)!] = v;
  return out;
}

/**
 * Move every reference to a song id onto its new id: `ids` maps old → new for each song whose id changed (entries
 * that map an id to itself are ignored). Marks the project dirty when something moved — the load's own suppression
 * keeps an opening project clean. Returns how many routes and per-song transport entries moved.
 */
export function remapSongIds(ids: ReadonlyMap<string, string>): number {
  const changed = new Map([...ids].filter(([from, to]) => from && to && from !== to));
  if (!changed.size) return 0;
  let routesMoved = 0, valuesMoved = 0;

  const routes = useRouting.getState().mappings;
  if (routes.some((m) => m.songId && changed.has(m.songId))) {
    setMappings(routes.map((m): Mapping => {
      if (!m.songId || !changed.has(m.songId)) return m;
      routesMoved++;
      return { ...m, songId: changed.get(m.songId)! };
    }));
  }

  const apps = useSettings.getState().set.transportApps || [];
  let appsChanged = false;
  const nextApps = apps.map((a): TransportApp => {
    const songValues = remapKeys(a.songValues, changed);
    const songCues = remapKeys(a.songCues, changed);
    const songAddr = remapKeys(a.songAddr, changed);
    const songTimelines = remapKeys(a.songTimelines, changed);
    if (!songValues && !songCues && !songAddr && !songTimelines) return a;
    appsChanged = true;
    for (const rec of [a.songValues, a.songCues, a.songAddr, a.songTimelines]) valuesMoved += Object.keys(rec || {}).filter((k) => changed.has(k)).length;
    return { ...a, ...(songValues && { songValues }), ...(songCues && { songCues }), ...(songAddr && { songAddr }), ...(songTimelines && { songTimelines }) };
  });
  if (appsChanged) {
    useSettings.setState((s) => ({ set: { ...s.set, transportApps: nextApps } }));
    markProjectDirty('project');
  }

  const { notchOsc } = useSettings.getState().set, sent = remapKeys(notchOsc.sent, changed);
  if (sent) {
    useSettings.setState((s) => ({ set: { ...s.set, notchOsc: { ...notchOsc, sent } } }));
    markProjectDirty('project');
  }

  const n = routesMoved + valuesMoved;
  renameSessionState(changed);

  if (n) {
    const what = [routesMoved && `${routesMoved} SONG route${routesMoved === 1 ? '' : 's'}`, valuesMoved && `${valuesMoved} per-song transport value${valuesMoved === 1 ? '' : 's'}`].filter(Boolean).join(' and ');
    const to = changed.size === 1 ? `the song's new id (${[...changed.values()][0]})` : `${changed.size} new song ids`;
    log('info', 'set list', `${what} moved to ${to}`);
  }
  return n;
}

/** What only this session holds about a song: none of it is saved with the project, so nothing here marks it dirty. */
function renameSessionState(ids: ReadonlyMap<string, string>): void {
  const id = (v: string | null) => (v !== null && ids.get(v)) || v;
  renameSongHistory(ids);
  renameLaneCaptures(ids);
  const hints = remapKeys(useLyrics.getState().hints, ids);
  if (hints) useLyrics.setState((s) => ({ hints, rev: s.rev + 1 }));
  const langs = remapKeys(useLyrics.getState().langs, ids);
  if (langs) useLyrics.setState((s) => ({ langs, rev: s.rev + 1 }));
  const la = useLightAct.getState();
  const sessions = remapKeys(la.sessions, ids);
  if (sessions || id(la.songId) !== la.songId || la.skipped.some((x) => ids.has(x))) {
    useLightAct.setState((s) => ({ songId: id(s.songId), sessions: sessions ?? s.sessions, skipped: s.skipped.map((x) => id(x)!), rev: s.rev + 1 }));
  }
  const tempo = useTempo.getState().songId;
  if (id(tempo) !== tempo) useTempo.setState({ songId: id(tempo) });
  const { sourceId, targetId } = useSongTransfer.getState();
  if (id(sourceId) !== sourceId || id(targetId) !== targetId) useSongTransfer.setState((s) => ({ sourceId: id(sourceId), targetId: id(targetId), rev: s.rev + 1 }));
}
