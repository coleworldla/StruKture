/**
 * DECK SYNC over MCP [0.40.0] — get_decks (read) and adopt_cues (write): the decks DECK SYNC sees and the set-list songs
 * they play, a deck's rekordbox cues, and ADOPT CUES itself. Spread into engine/mcp.ts TOOLS after DECK_TOOLS (never inside
 * it: DECK_TOOLS' FOLLOW opens DECK HISTORY); FOLLOW THE MODEL opens DECK VIEWER on the first get_decks and, for an adopt,
 * CUE SHEET on the first changed cue (the active song) or that song in SET LIST (another one). Every module is imported
 * when a tool runs: mcp.ts imports this one at load.
 */
import type { McpTool } from './mcp';
import type { Song } from '@/store/app';

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });
const bool = (description: string) => ({ type: 'boolean', description });
const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** an adopt refused before ADOPT CUES ran: its own `cues` LOG line too, as ADOPT CUES writes for a refusal of its own */
async function refused(why: string): Promise<never> {
  const { log } = await import('@/log/log');
  log('warn', 'cues', `ADOPT CUES · nothing adopted — ${why} (mcp)`);
  throw new Error(why);
}

const only = (a: Record<string, unknown>, keys: string[]) => { for (const k of Object.keys(a)) if (!keys.includes(k)) throw new Error(`unknown argument: ${k}`); };
const playerArg = (v: unknown): number => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 1) throw new Error('player must be a player number (get_decks lists the decks)');
  return v;
};

/** a song by id, exact name, then a name that contains it; empty = the active song (as mcp.ts resolveSong — importing it would be a cycle) */
async function resolveSong(ref: unknown): Promise<{ i: number; song: Song }> {
  const { useApp } = await import('@/store/app');
  const app = useApp.getState();
  const q = String(ref ?? '').trim();
  let i: number;
  if (!q) i = app.activeSong;
  else {
    i = app.songs.findIndex((s) => s.id === q);
    if (i < 0) i = app.songs.findIndex((s) => s.name.toLowerCase() === q.toLowerCase());
    if (i < 0) i = app.songs.findIndex((s) => s.name.toLowerCase().includes(q.toLowerCase()));
  }
  const song = app.songs[i];
  if (!song) throw new Error(q ? `no song matches "${q}"` : 'no song is loaded — add one to the set list');
  return { i, song };
}

export const DECK_SYNC_TOOLS: McpTool[] = [
  {
    name: 'get_decks',
    description: 'DECK SYNC: the decks it sees on the Pro DJ Link network and the ones MIX hears — each player\'s track (title, artist, length, key, BPM), playhead, pitch, PLAY / ON AIR / MASTER, how many rekordbox cues the player sent (null = no cue list was read; cueWhy says why when the cues were not asked, a read failed, a list did not answer in time, is no longer asked or was answered "none" — cueRefused lists those), and the set-list song it plays (and how it was matched: linked, title, name, length, heard, test, armed); each slot\'s ARM (arm: next = the song the next track it loads plays, now = the track it took and its verdict — agrees, decides, overruled, not-heard) and armAuto; which deck DECK SYNC follows and the TRIM; cueSkips: the cue lists a player is no longer asked for, and why. player: one deck only. cues: true with player — that deck\'s rekordbox cues as the player sends them (hot cue letter, loop, rekordbox time and the song time with TRIM, name, colour) and what that source can carry. Read-only.',
    inputSchema: obj({
      player: num('one deck only: its player number (MIX is 21, MIX 2 is 22)'), cues: bool('with player: that deck\'s rekordbox cues as the player sends them'),
      packets: bool('DECK FADERS [0.59.11]: the mixer packets captured on the DJ network (ports 50001 / 50002, every kind but a player\'s own status, beat and position) — each kind\'s last bytes in hex and the byte offsets that moved since the capture began, to find the bytes a channel fader moves'),
      resetPackets: bool('with packets: start the capture again after this read'),
    }),
    run: async (a) => {
      only(a, ['player', 'cues', 'packets', 'resetPackets']);
      if (a.cues !== undefined && typeof a.cues !== 'boolean') throw new Error('cues must be true or false');
      for (const k of ['packets', 'resetPackets'] as const) if (a[k] !== undefined && typeof a[k] !== 'boolean') throw new Error(`${k} must be true or false`);
      if (a.resetPackets === true && a.packets !== true) throw new Error('resetPackets goes with packets: true');
      const player = a.player === undefined ? null : playerArg(a.player);
      if (a.cues === true && player == null) throw new Error('cues needs a player');
      const { isNative } = await import('@/bridge/juce');
      if (!isNative()) return { note: 'the decks need the desktop app', decks: [] };
      const { deckSyncConfig, useDeckSync } = await import('./deckSync');
      const { deckLabel } = await import('./deckMatch');
      const { cueReadWhy } = await import('./deckCuePlan');
      const { useApp } = await import('@/store/app');
      const c = deckSyncConfig();
      const D = useDeckSync.getState();
      const songs = useApp.getState().songs;
      const nameOf = (id: string) => songs.find((s) => s.id === id)?.name ?? null;
      const armView = (p: number) => {
        const arm = c.arms[p - 1] ?? {};
        const took = D.armed[p];
        return {
          next: arm.next ? { songId: arm.next.songId, song: nameOf(arm.next.songId) } : null,
          now: arm.now ? { songId: arm.now.songId, song: nameOf(arm.now.songId), verdict: took?.verdict ?? 'not-heard' } : null,
        };
      };
      let decks = D.snap?.decks ?? [];
      // DECK SYNC off: only what MIX hears (the network's decks are not read)
      if (!c.on) decks = decks.filter((d) => d.mix);
      if (player != null) {
        decks = decks.filter((d) => d.player === player);
        if (!decks.length) throw new Error(`no player ${player} — get_decks lists the decks`);
      }
      const out: Record<string, unknown> = {
        deckSync: { on: c.on, follow: c.follow, mode: c.mode, pitch: c.pitch, trimMs: c.trimMs, joined: !!D.snap?.joined, message: D.snap?.message ?? '' },
        following: D.following,
        decks: decks.map((d) => {
          const m = D.matches[d.player] ?? null;
          const s = m ? songs[m.i] : undefined;
          const t = d.track;
          return {
            player: d.player, label: deckLabel(d.player), name: d.name, playing: d.playing, onAir: d.onAir, master: d.master, heard: !!d.mix,
            positionSec: r3(d.positionSec), pitchPercent: r3(d.pitchPercent), bpm: r3(d.effectiveBpm),
            track: { state: t.state, title: t.title, artist: t.artist, durationSec: t.durationSec, key: t.key, trackKey: t.trackKey ?? '',
              cues: t.cues == null || t.cues < 0 ? null : t.cues, cueSource: t.cueSource ?? '', cueState: t.cueState ?? '',
              // why a read came back short [0.40.0]: cues never asked (no player number), lists skipped, lists that did not
              // answer in time, lists the player answered "none" to (cueRefused), a read that failed
              cueSkipped: t.cueSkipped ?? [], cueUnanswered: t.cueUnanswered ?? [], cueRefused: t.cueRefused ?? [], cueError: t.cueError ?? '', cueWhy: cueReadWhy(t) },
            song: m && s ? { songId: s.id, song: s.name, index: m.i, how: m.how } : null,
            // ARM [0.59.10]: the slot's arm — next: the next track loaded; now: the track it took, and what it did there
            ...(!d.mix && d.player >= 1 && d.player <= 6 && { arm: armView(d.player) }),
            // DECK FADERS [0.59.11]: the channel fader as the mixer sends it (null while the host reads none: DECK VIEWER shows ON AIR)
            ...(!d.mix && { fader: typeof d.fader === 'number' ? r3(d.fader) : null, onAirFromMixer: d.onAirFromMixer }),
          };
        }),
        // ARM [0.59.10]: every slot's arm (empty slots too), and AUTO ARM
        arms: Array.from({ length: 6 }, (_, k) => ({ player: k + 1, ...armView(k + 1) })).filter((x) => x.next || x.now),
        armAuto: c.armAuto,
        // the cue lists DECK SYNC no longer asks a player for, and why: silent (no answer on several tracks in a row) — asked
        // again after a media change, or for a track loaded again [0.40.0]
        cueSkips: (D.snap?.devices ?? []).filter((v) => v.cueSkip?.length).map((v) => ({ player: v.player, name: v.name, lists: v.cueSkip })),
      };
      if (!c.on) out.note = 'DECK SYNC is off — switch it on in the DECK SYNC panel';
      if (a.packets === true) {
        const { invoke } = await import('@/bridge/juce');
        const raw = await invoke<{ otherPackets?: unknown[] }>('djLinkSnapshot', [{ packets: a.resetPackets === true ? 'reset' : true }]);
        out.packets = raw.otherPackets ?? [];
        out.packetsNote = 'each kind (port, type, sender): count, ageMs, size, hex (the last one), firstHex (the first since the capture began) and changed — the byte offsets that have differed between them. Move one channel fader, then read again: its bytes are in changed.';
      }
      if (a.cues === true && player != null) {
        const d = decks[0];
        if (d.mix) throw new Error('the decks MIX hears have no rekordbox cues');
        const { fetchDeckCues } = await import('./deckCues');
        const { HOT_LETTERS, rbCueKey } = await import('./deckCuePlan');
        const got = await fetchDeckCues(player, d.track.trackKey ?? '');
        if ('error' in got) throw new Error(got.error);
        out.cues = {
          player, source: got.source, scope: got.scope,
          list: got.cues.map((q) => ({
            key: rbCueKey(q), hot: q.hot >= 1 ? HOT_LETTERS[q.hot - 1] : null, loop: q.loop, startSec: r3(q.startMs / 1000), endSec: q.endMs != null ? r3(q.endMs / 1000) : null,
            songTimeSec: r3(q.startMs / 1000 + c.trimMs / 1000), name: q.name, color: q.color,
          })),
        };
      }
      return out;
    },
  },
  {
    name: 'adopt_cues',
    description: 'ADOPT CUES: bring the DJ\'s rekordbox hot cues (A–H) and memory points, with their names and colours, into a set-list song as GENERAL cues — from a deck on the Pro DJ Link network (player: the track it has loaded goes into the song that deck plays) or from the rekordbox XML imported in DECK SYNC (from: "xml"). Each lands at its rekordbox time + DECK SYNC TRIM, where FOLLOW plays it; a loop becomes a cue at its start. Adopting again updates the cues in place and keeps the user\'s work: a nudge keeps its offset, a name, department or notes stay, and a cue the user owns that rekordbox moved or renamed is held and reported (held). It never adds a cue twice, and removes a cue rekordbox no longer has unless the user gave it something. The song that is playing is refused unless whilePlaying is true — its cues should not change mid-song. One undo step in that song, one LOG line. song: id or name; empty = the deck\'s song (with player) or the active song.',
    inputSchema: obj({
      song: str('the set-list song: id or name; empty = the deck\'s song (with player) or the active song'),
      from: { type: 'string', enum: ['deck', 'xml'], description: 'deck: a player on the network · xml: the rekordbox XML imported in DECK SYNC; empty = the best there is (a deck with its full cue list, the XML, a deck with its older one)' },
      player: num('the player whose loaded track to adopt (from: deck)'),
      whilePlaying: bool('true: adopt into the song that is playing all the same'),
    }),
    run: async (a) => {
      only(a, ['song', 'from', 'player', 'whilePlaying']);
      if (a.from !== undefined && a.from !== 'deck' && a.from !== 'xml') throw new Error('from must be "deck" or "xml"');
      if (a.whilePlaying !== undefined && typeof a.whilePlaying !== 'boolean') throw new Error('whilePlaying must be true or false');
      if (a.song !== undefined && typeof a.song !== 'string') throw new Error('song must be a song id or name');
      const player = a.player === undefined ? null : playerArg(a.player);
      if (player != null && a.from === 'xml') throw new Error('player is for from: "deck" — leave it out to adopt from the rekordbox XML');
      const { useApp } = await import('@/store/app');
      const { useDeckSync } = await import('./deckSync');
      const { adoptCues } = await import('./deckCues');
      const { pickAdoptSource } = await import('./deckCuePlan');
      const songs = useApp.getState().songs;
      const D = useDeckSync.getState();
      let target: Song;
      let src: { from: 'deck'; player: number } | { from: 'xml' };
      if (player != null) {
        const d = D.snap?.decks.find((x) => x.player === player);
        if (!d) return refused(`no player ${player} — get_decks lists the decks`);
        const m = D.matches[player] ?? null;
        const deckSong = m ? songs[m.i] : undefined;
        if (a.song) target = (await resolveSong(a.song)).song;
        else if (deckSong) target = deckSong;
        else return refused(d.mix ? 'the decks MIX hears have no rekordbox cues' : `player ${player} plays a track that is not in the set list — LINK it to a song in DECK SYNC first`);
        // a deck that plays another song is refused by ADOPT CUES itself, in its own words
        src = { from: 'deck', player };
      } else {
        const { i, song } = await resolveSong(a.song);
        target = song;
        const decks = D.snap?.decks ?? [];
        if (a.from === 'xml') src = { from: 'xml' };
        else if (a.from === 'deck') {
          // a deck only: the same choice as CUE SHEET's, with the XML left out of it
          const pick = pickAdoptSource(i, songs.map((s, k) => (k === i ? { ...s, dj: undefined } : s)), decks, D.matches, D.following);
          if (!pick.src || pick.src.from !== 'deck') return refused(`no deck on the network plays "${song.name}" — get_decks lists the decks and their songs`);
          src = { from: 'deck', player: pick.src.player };
        } else {
          const pick = pickAdoptSource(i, songs, decks, D.matches, D.following);
          // (the panel's words have curly quotes; a LOG line and a refusal have straight ones)
          if (!pick.src) return refused(pick.why.replace(/[“”]/g, '"'));
          src = pick.src.from === 'deck' ? { from: 'deck', player: pick.src.player } : { from: 'xml' };
        }
      }
      const r = await adoptCues(target.id, src, 'mcp', { whilePlaying: a.whilePlaying === true });
      if (!r.ok) throw new Error(r.why);
      const { songDataFor } = await import('./state');
      const p = r.plan;
      return {
        songId: r.songId, song: r.song, active: r.active, from: r.from, ...(r.player != null && { player: r.player }), cueSource: r.cueSource, changed: r.changed,
        added: p.added, updated: p.updated, unchanged: p.unchanged, removed: p.removed, kept: p.kept, held: p.held, dropped: p.dropped, skipped: p.skipped,
        firstCueId: p.firstId,
        heldCues: p.heldList.map((h) => ({ id: h.id, name: h.name, at: r3(h.t), rekordboxAt: r3(h.newT) })),
        cues: [...songDataFor(r.songId).cues].filter((c) => c.src?.kind === 'rb').sort((x, y) => x.t - y.t)
          .map((c) => ({ id: c.id, t: r3(c.t), name: c.name, key: c.src!.key, color: c.color ?? null })),
      };
    },
  },
  {
    name: 'arm_deck',
    description: 'ARM (DECK VIEWER) [0.59.10]: arm a set-list song on a deck slot (player 1-6) — one-shot. The track the deck holds when StruKture cannot tell what it is (DECK VIEWER shows "not in the set list"), else the next track the deck loads, plays that song until it leaves the deck — unless the track is clearly another set-list song (linked to it, its rekordbox title, a test deck\'s own song), which then plays and the arm reads overruled. For a track that should always be one song, LINK it in DECK SYNC instead. song: id or name; clear: true disarms the slot. fromSetList: true arms the set list\'s next songs on the decks FOLLOW does not follow (ARM FROM SET LIST). auto: true / false switches AUTO ARM (each time FOLLOW takes another song, the other decks are armed with the next songs). Returns every slot\'s arm (get_decks reads them too). Said in the LOG.',
    inputSchema: obj({
      player: num('the deck slot, 1-6 (with song or clear)'),
      song: str('the set-list song to arm: id or name'),
      clear: bool('true: disarm the slot'),
      fromSetList: bool('true: ARM FROM SET LIST'),
      auto: bool('AUTO ARM on (true) or off (false)'),
    }),
    run: async (a) => {
      only(a, ['player', 'song', 'clear', 'fromSetList', 'auto']);
      for (const k of ['clear', 'fromSetList', 'auto'] as const) if (a[k] !== undefined && typeof a[k] !== 'boolean') throw new Error(`${k} must be true or false`);
      if (a.song !== undefined && typeof a.song !== 'string') throw new Error('song must be a song id or name');
      const slot = a.player === undefined ? null : playerArg(a.player);
      if (slot != null && slot > 6) throw new Error('deck slots are 1-6');
      if ((a.song !== undefined || a.clear === true) && slot == null) throw new Error('song and clear need a player (1-6)');
      if (a.song !== undefined && a.clear === true) throw new Error('song or clear, not both');
      if (a.song === undefined && a.clear !== true && a.fromSetList !== true && a.auto === undefined) throw new Error('nothing to do: give player with song or clear, fromSetList: true, or auto');
      const { armDeck, armFromSetList, deckSyncConfig, setArmAuto, useDeckSync } = await import('./deckSync');
      const { useApp } = await import('@/store/app');
      let armed: ReturnType<typeof armFromSetList> | undefined;
      let target: string | undefined;
      if (slot != null && (a.song !== undefined || a.clear === true)) {
        const songId = a.clear === true ? null : (await resolveSong(a.song)).song.id;
        const r = armDeck(slot, songId, { by: 'mcp' });
        if (!r.ok) throw new Error(r.why);
        target = r.target;
      }
      if (a.auto !== undefined) setArmAuto(a.auto as boolean);
      if (a.fromSetList === true) armed = armFromSetList('mcp');
      const c = deckSyncConfig();
      const songs = useApp.getState().songs;
      const nameOf = (id: string) => songs.find((s) => s.id === id)?.name ?? null;
      const D = useDeckSync.getState();
      return {
        ...(target && { target }),
        ...(armed && { armed: armed.map((x) => ({ player: x.player, song: x.song, songId: x.songId, target: x.target })) }),
        armAuto: c.armAuto,
        arms: c.arms.map((arm, k) => ({
          player: k + 1,
          next: arm.next ? { songId: arm.next.songId, song: nameOf(arm.next.songId) } : null,
          now: arm.now ? { songId: arm.now.songId, song: nameOf(arm.now.songId), verdict: D.armed[k + 1]?.verdict ?? 'not-heard' } : null,
        })).filter((x) => x.next || x.now),
      };
    },
  },
];
