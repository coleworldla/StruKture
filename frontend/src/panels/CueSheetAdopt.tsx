/**
 * CUE SHEET › ADOPT CUES [0.40.0] — the DJ's rekordbox hot cues and memory points as the active song's cues: from a deck
 * that has the song's track loaded, else from the rekordbox XML imported in DECK SYNC. Shown when the song is linked to
 * rekordbox or DECK SYNC is on. Its own component, subscribed to a primitive key, so a DECK SYNC poll (every 40-150 ms)
 * re-renders neither it nor CUE SHEET's bar.
 */
import { useEffect, useState } from 'react';
import { useApp } from '@/store/app';
import { useSettings } from '@/settings/settings';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { useDeckSync } from '@/engine/deckSync';
import { useTransport } from '@/engine/clock';
import { isPlayingSong, useCues } from '@/engine/cues';
import { adoptCues, adoptKey, adoptSourceFor } from '@/engine/deckCues';
import { olderListNote } from '@/engine/deckCuePlan';
import { heldBackFor, heldBackWhy } from '@/engine/libraryStore';

/** what a deck's older list carries, and why its full one is missing [0.40.0] (read at render: the button's key re-renders it) */
function olderListOf(player: number): string {
  const snap = useDeckSync.getState().snap;
  const d = snap?.decks.find((x) => x.player === player);
  const extSkip = snap?.devices.find((v) => v.player === (d?.track.sourcePlayer || player))?.cueSkip?.find((x) => x.tier === 'ext')?.why;
  return olderListNote(d?.track ?? {}, extSkip);
}

export function AdoptCuesButton() {
  const active = useApp((s) => s.activeSong);
  const song = useApp((s) => s.songs[s.activeSong]);
  const on = useSettings((s) => normalizeDeckSync(s.set.deckSync).on);
  useDeckSync((s) => adoptKey(s, active));
  useTransport((s) => s.playing);
  useCues((s) => s.rev);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ ok: boolean; text: string; songId: string } | null>(null);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), done.ok ? 3000 : 8000);
    return () => clearTimeout(t);
  }, [done]);
  if (!song || (!song.dj && !on)) return null;

  if (busy) return <button className="cbtn" disabled data-help-title="ADOPT CUES" data-help={`Reading the DJ's cues and adding them to “${song.name}”.`}>ADOPTING…</button>;
  if (done && done.songId === song.id) {
    // the result for a few seconds; a click puts the button back at once
    return (
      <button className="cbtn" data-help-title={done.ok ? 'Cues adopted' : 'Not adopted'} data-help={done.text} onClick={() => setDone(null)}>
        {done.ok ? '✓ ADOPTED' : '⚠ NOT ADOPTED'}
      </button>
    );
  }

  const { src, why } = adoptSourceFor(active);
  const held = heldBackFor(song.id);
  const playing = isPlayingSong(song.id);
  const not = held.length ? `“${song.name}” is held back — ${heldBackWhy(held)}`
    : playing ? `“${song.name}” is the song that is playing — its cues do not change mid-song; adopt after it, or into the next song`
    : !src ? why : '';
  if (not || !src) {
    return <button className="cbtn" disabled data-help-title="ADOPT CUES" data-help={`ADOPT CUES brings the DJ's rekordbox hot cues and memory points into this song — not now: ${not || why}.`}>ADOPT CUES</button>;
  }
  const s = src.count === 1 ? '' : 's';
  const help = src.from === 'deck'
    ? `Bring the DJ's rekordbox cues for “${song.name}” in from player ${src.player} — ${src.count} cue${s}, hot cues A–H and memory points with their names and colours — as GENERAL cues at the deck's time (DECK SYNC › TRIM applied); a loop becomes a cue at its start. Adopting again updates them in place and keeps what you did: a nudge keeps its offset, and a name, department or notes you gave a cue stay. One undo.`
      + (src.cueSource === 'std'
        ? ` ${olderListOf(src.player)} IMPORT REKORDBOX XML in DECK SYNC for all of them.`
        // the colour bytes of the player's list are not yet checked against a player's screen (spec 0.40.0 Q3)
        : ' The colours are read from the player and may need checking against its screen.')
    : `Bring the DJ's rekordbox cues for “${song.name}” in from the rekordbox XML (DECK SYNC › IMPORT REKORDBOX XML) — ${src.count} cue${s}, hot cues A–H and memory points with their names and colours — as GENERAL cues (DECK SYNC › TRIM applied); a loop becomes a cue at its start. Adopting again updates them in place and keeps what you did. One undo.`;
  const id = song.id;
  return (
    <button className="cbtn" data-help-title="ADOPT CUES" data-help={help}
      onClick={async () => {
        setBusy(true);
        const r = await adoptCues(id, src.from === 'deck' ? { from: 'deck', player: src.player } : { from: 'xml' });
        setDone({ ok: r.ok, text: r.ok ? r.line : r.why, songId: id });
        setBusy(false);
      }}>ADOPT CUES</button>
  );
}
