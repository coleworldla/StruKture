import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { useApp } from '@/store/app';
import { deckLabel, slotName, type DjDeck } from '@/engine/deckMatch';
import { armDeck, armFromSetList, clearableDecks, clearDecks, clearLastSeen, followOutput, MATCH_HOW, setArmAuto, setDeckName, setDeckSync, setDesignator, setFollowOutput, useDeckSync, type FollowOutput } from '@/engine/deckSync';
import type { DeckMatch } from '@/engine/deckMatch';
import { cueTestDeck, ejectTestDeck, loadTestDeck, playTestDeck, seekTestDeck, setTestMaster, setTestOnAir } from '@/engine/deckTest';
import { DECK_SLOTS } from '@/settings/deckSyncConfig';
import { overviewFor, useDeckVisuals, visualFor, type DeckVisual } from '@/engine/deckVisual';
import { DECK_FEATURES, deckPositionNow, deckSongId, deckSourceKey, deckSourceName, deckVisualKey, type DeckFeature } from '@/engine/deckWave';
import { routeMenuSources } from '@/engine/routeFrom';
import { openRouteMenu } from '@/shell/routeMenuStore';
import { essSong, useEssentia } from '@/engine/essentia';
import { artFor, useDeckArt } from '@/engine/deckArt';
import { barsBeats, beatState, PHRASE_COLOURS } from '@/engine/deckPhrases';
import { cannotSave, entryForDeck, saveEntry, useDeckHistory } from '@/engine/deckHistory';
import { adoptCues } from '@/engine/deckCues';
import { deckAdoptWhy, olderListNote } from '@/engine/deckCuePlan';
import { isPlayingSong } from '@/engine/cues';
import { heldBackFor, heldBackWhy } from '@/engine/libraryStore';
import { useTransport } from '@/engine/clock';
import { setDeckViewerLayout, usePrefs } from '@/persist/prefs';
import { skinVar } from '@/theme/skin';
import { deckShowClock } from '@/engine/deckClock';
import { drawOverview, drawScroll } from './deckViewerDraw';
import './deckViewer.css';

const ZOOMS = [4, 8, 16, 32] as const;
const ACCENT = '#ff4d8f';

const fmt = (s: number): string => {
  if (!Number.isFinite(s)) return '--:--.-';
  const neg = s < 0;
  const a = Math.abs(s);
  const m = Math.floor(a / 60);
  return `${neg ? '−' : ''}${String(m).padStart(2, '0')}:${(a - m * 60).toFixed(1).padStart(4, '0')}`;
};

const visualKeyFor = deckVisualKey;

/**
 * Right-click a deck's waveform, beats or bar: the route menu for its seven DECK· sources [0.42.0] — LOW, MID, HIGH,
 * LEVEL, HIT, BEAT, BAR at this deck's playhead (with DECK VIEWER's AHEAD) — starting on the one that element shows.
 */
function deckRouteMenu(player: number, pick: DeckFeature) {
  return (e: ReactMouseEvent<HTMLElement>) => {
    const { sources, pick: at } = routeMenuSources(DECK_FEATURES.map((x) => deckSourceKey(player, x.f)), deckSourceKey(player, pick));
    openRouteMenu(e, sources, 'DECK VIEWER', { pick: at });
  };
}

/** The beat bar's text and colours, written only when they change (the frame runs 60 times a second). */
function setText(el: HTMLElement | null, text: string): void { if (el && el.textContent !== text) el.textContent = text; }

/** SAVE on a deck: its track into DECK HISTORY (kept) and its file off the player into Saved Tracks. */
function DeckSave({ d }: { d: DjDeck }) {
  const key = d.track?.trackKey || '';
  const entry = useDeckHistory((s) => (key ? [...s.entries].reverse().find((e) => e.trackKey === key) ?? null : null));
  const saving = useDeckHistory((s) => (entry ? s.saving[entry.id] : undefined));
  const probe = { slot: d.track?.slot ?? 0, sourceIp: d.ip || 'x', rekordboxId: d.track?.rekordboxId ?? 0, filePath: d.track?.filePath ?? '' };
  const why = cannotSave(probe as Parameters<typeof cannotSave>[0]);
  if (d.mix) return null;
  if (entry?.savedPath) return <span className="dv-saved" data-help-title="Saved" data-help={`This track's file is in ${entry.savedPath} — DECK HISTORY has it, with ADD TO SET LIST.`}>✓ SAVED</span>;
  if (saving && (saving.state === 'queued' || saving.state === 'running'))
    return <span className="dv-saved" data-help-title="Saving" data-help="The track's file is being copied off the player — DECK HISTORY shows its progress and can stop it.">SAVING {saving.total ? Math.round((saving.done / saving.total) * 100) : 0}%</span>;
  return (
    <button className="dv-save" disabled={!!why || !key}
      data-help-title="SAVE"
      data-help={why ? `SAVE copies a track's file off the player — not this one: ${why}.` : 'Copy this track\'s audio file off the DJ\'s USB stick or SD card into StruKture\'s Saved Tracks folder, to add it to a set list and work on it later. It is kept in DECK HISTORY. Only for tracks the DJ is happy for you to have.'}
      onClick={() => { const e = entryForDeck(d); if (e) void saveEntry(e.id); }}>⤓ SAVE</button>
  );
}

/**
 * ADOPT n CUES on a deck [0.40.0]: the track's rekordbox hot cues and memory points into the set-list song the deck plays
 * (any song of the set, not only the active one). Nothing for a MIX deck, or from a host too old to read the cues.
 */
function DeckAdopt({ d }: { d: DjDeck }) {
  const match = useDeckSync((s) => s.matches[d.player] ?? null);
  const song = useApp((s) => (match ? s.songs[match.i] : undefined));
  // why the source player is no longer asked for its full cue list, when it is not (its older list is all there is then)
  const extSkip = useDeckSync((s) => s.snap?.devices.find((v) => v.player === (d.track.sourcePlayer || d.player))?.cueSkip?.find((x) => x.tier === 'ext')?.why);
  // play / stop re-renders it: the song that is playing cannot take cues
  useTransport((s) => s.playing);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(null), done.ok ? 4000 : 8000);
    return () => clearTimeout(t);
  }, [done]);
  if (d.mix || d.track.cues === undefined) return null;
  if (done) {
    return done.ok
      ? <span className="dv-saved" data-help-title="Cues adopted" data-help={done.text}>✓ ADOPTED</span>
      : <span className="dv-adopt-fail" data-help-title="Not adopted" data-help={done.text}>⚠ NOT ADOPTED</span>;
  }
  const held = song ? heldBackFor(song.id) : [];
  const why = deckAdoptWhy(d, match, song, held.length ? heldBackWhy(held) : '', !!song && isPlayingSong(song.id));
  const n = d.track.cues;
  const s = n === 1 ? '' : 's';
  if (busy) {
    return <button className="dv-save" disabled data-help-title="ADOPT CUES" data-help={`Reading this track's cues from the player and adding them to “${song?.name ?? 'its song'}”.`}>ADOPTING…</button>;
  }
  if (why || !song) {
    return <button className="dv-save" disabled data-help-title="ADOPT CUES" data-help={`ADOPT CUES brings a track's rekordbox cues into its set-list song — not now: ${why || 'this track is not in the set list'}.`}>ADOPT CUES</button>;
  }
  const help = `Bring this track's ${n} rekordbox cue${s} — hot cues A–H and memory points, with the names and colours the DJ gave them — into “${song.name}” as GENERAL cues at the deck's time (DECK SYNC › TRIM applied); a loop becomes a cue at its start. Adopting again updates them in place instead of adding them twice, and keeps what you did: a cue you nudged keeps its offset, and a name, department or notes you gave it stay. One undo, in “${song.name}”.`
    + (d.track.cueSource === 'std' ? ` ${olderListNote(d.track, extSkip)} The rekordbox XML has them all (CUE SHEET › ADOPT CUES uses it when no deck has the track).`
      // the colour bytes of the player's list are not yet checked against a player's screen (spec 0.40.0 Q3)
      : ' The colours are read from the player and may need checking against its screen.')
    + (match?.how === 'length' ? ` The track was matched to “${song.name}” by its length only — LINK it in DECK SYNC if that is the wrong song.` : '');
  return (
    <button className="dv-save" data-help-title="ADOPT CUES" data-help={help}
      onClick={async () => {
        setBusy(true);
        const r = await adoptCues(song.id, { from: 'deck', player: d.player });
        setDone({ ok: r.ok, text: r.ok ? r.line : r.why });
        setBusy(false);
      }}>{`ADOPT ${n} CUE${n === 1 ? '' : 'S'}`}</button>
  );
}

/** A slot's name, typed in place (DJ A, Booth …) and kept with the project [0.59.6]. */
function SlotName({ player }: { player: number }) {
  const saved = normalizeDeckSync(useSettings((s) => s.set.deckSync)).names[player - 1] ?? '';
  const [text, setText] = useState<string | null>(null);
  const commit = () => { if (text !== null && text.trim() !== saved) setDeckName(player, text); setText(null); };
  return (
    <input className="dv-name" value={text ?? saved} placeholder="name" maxLength={24} spellCheck={false}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setText(null); }}
      data-help-title={`Deck ${player}'s name`} data-help={`A name for player ${player}'s slot — DJ A, Booth, Backup … It stays with the project, whether a player is on ${player} or not.`} />
  );
}

/** The designators a slot holds now: A, B — and M when DECK SYNC follows it [0.59.6]. */
function SlotMarks({ player, following }: { player: number; following: boolean }) {
  const des = useDeckSync((s) => s.designated);
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const marks = [des.a === player && 'A', des.b === player && 'B'].filter(Boolean) as string[];
  return (
    <span className="dv-marks">
      {marks.map((m) => (
        <span key={m} className="dv-mark" data-help-title={`Designator ${m}`}
          data-help={`${m} holds deck ${player}${(m === 'A' ? cfg.deckA : cfg.deckB) ? ' — pinned, whatever the decks do' : ' — AUTO: the first deck that connected, kept while it stays'}. Change it on the A / B row above.`}>{m}</span>
      ))}
      {following && <span className="dv-mark m" data-help-title="M — followed" data-help="DECK SYNC follows this deck: the transport plays its song, so TIMECODE OUT, ROUTING and every app following StruKture follow it.">M</span>}
    </span>
  );
}

/**
 * ARM on a slot [0.59.10]: what is armed — NEXT ▸ a song (the next track the deck loads), ARMED (the track it took: ✓ it
 * is that song, ARMED the arm decides, ⚠ it is clearly another song) — and the ARM… menu: a set-list song, or DISARM.
 */
function ArmControl({ player, hasTrack, known }: { player: number; hasTrack: boolean; known: boolean }) {
  const arm = normalizeDeckSync(useSettings((s) => s.set.deckSync)).arms[player - 1] ?? {};
  const took = useDeckSync((s) => s.armed[player] ?? null);
  const match = useDeckSync((s) => s.matches[player] ?? null);
  const songs = useApp((s) => s.songs);
  const [why, setWhy] = useState('');
  const nameOf = (id: string) => songs.find((s) => s.id === id)?.name ?? 'a song no longer in the set list';
  const playable = songs.filter((s) => !s.filler && !s.missing && (s.dur ?? 0) > 0);
  const armedName = arm.now ? nameOf(arm.now.songId) : '';
  const trackSong = match ? songs[match.i]?.name ?? '' : '';
  return (
    <span className="dv-armbox">
      {arm.now && (took?.verdict === 'agrees'
        ? <span className="dv-arm ok" data-help-title="ARMED ✓" data-help={`Deck ${player} was armed with “${armedName}”, and its track is that song (${MATCH_HOW[match?.how ?? 'linked']}). One-shot: when the track leaves the deck the arm is spent.`}>✓ ARMED</span>
        : took?.verdict === 'decides'
          ? <span className="dv-arm on" data-help-title="ARMED" data-help={`StruKture cannot tell this track for sure, so the arm decides: it plays “${armedName}” — FOLLOW, the show clock and TIMECODE OUT take it. One-shot: when the track leaves the deck the arm is spent.`}>ARMED</span>
          : took?.verdict === 'overruled'
            ? <span className="dv-arm bad" data-help-title="ARMED — another song" data-help={`Deck ${player} was armed with “${armedName}”, but its track is clearly “${trackSong}” (${MATCH_HOW[match?.how ?? 'linked']}), so “${trackSong}” plays. The DJ changed the order, or the arm is wrong: DISARM it, or arm the right song.`}>⚠ ARMED “{armedName}”</span>
            : <span className="dv-arm wait" data-help-title="ARMED — not heard" data-help={`Armed with “${armedName}” on the track deck ${player} held — the deck is not heard now. When it comes back with that track, the arm holds; with another, it is spent.`}>ARMED “{armedName}”</span>)}
      {arm.next && <span className="dv-arm next" data-help-title="NEXT" data-help={`The next track deck ${player} loads plays “${nameOf(arm.next.songId)}” — unless it is clearly another set-list song (linked to it, or its rekordbox title), which then plays and the arm says so. One-shot.`}>NEXT ▸ {nameOf(arm.next.songId)}</span>}
      <select className="dv-load dv-armsel" value="" onChange={(e) => {
        const v = e.target.value;
        if (!v) return;
        const r = armDeck(player, v === '-' ? null : v);
        setWhy(r.ok ? '' : r.why);
      }}
        data-help-title="ARM"
        data-help={`Arm a set-list song on deck ${player}: ${hasTrack && !known ? `the track it holds now — StruKture cannot tell what it is — plays that song until it leaves the deck` : 'the next track it loads plays that song'}, unless the track is clearly another set-list song. One-shot, kept with the project. For a track that should always be one song, LINK it in DECK SYNC instead.`}>
        <option value="">ARM…</option>
        {playable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        {(arm.now || arm.next) && <option value="-">✕ DISARM</option>}
      </select>
      {why && <span className="dv-warn">{why}</span>}
    </span>
  );
}

/**
 * DECK FADERS [0.59.11]: the DJ's channel fader beside the deck, from the mixer over the DJ network — green up to where
 * it stands, the cap at its value (DjDeck.fader). Until the mixer's fader levels are read, ON AIR — the mixer's on-air
 * flag for that channel — as a dim full or empty bar.
 */
function DeckFader({ d }: { d: DjDeck }) {
  const level = typeof d.fader === 'number' && Number.isFinite(d.fader) ? Math.max(0, Math.min(1, d.fader)) : null;
  const v = level ?? (d.onAir ? 1 : 0);
  const help = level != null
    ? `Channel ${d.player}'s fader on the mixer, live: ${Math.round(level * 100)} %.`
    : `Channel ${d.player} ${d.onAir ? 'is on air' : 'is off air'}${d.onAirFromMixer ? ' (the mixer\'s on-air flag)' : ' (the player\'s own flag — no mixer heard)'}: full when on air, empty when not. The fader's level itself comes once StruKture reads the mixer's fader packets.`;
  return (
    <div className={`dv-fader ${level != null ? 'mixer' : 'air'}`} data-help-title={`CHANNEL ${d.player} FADER`} data-help={help}>
      <div className="dv-fader-scale"><span>10</span><span>5</span><span>0</span></div>
      <div className="dv-fader-track">
        <div className="dv-fader-fill" style={{ height: `${v * 100}%` }} />
        {level != null && <div className="dv-fader-cap" style={{ bottom: `${v * 100}%` }} />}
      </div>
    </div>
  );
}

/** how DECK SYNC knows a deck's song [0.59.10] — a guess (its name, its length) in amber: LINK the track, or ARM the deck */
const HOW_TAG: Partial<Record<DeckMatch['how'], { label: string; weak?: boolean; help: string }>> = {
  linked: { label: 'LINKED', help: 'This track is linked to its set-list song — DECK SYNC knows it for sure, whichever deck plays it.' },
  title: { label: 'BY TITLE', help: 'Matched by the rekordbox title and artist the song is linked to (IMPORT REKORDBOX XML or LINK) — sure. DECK SYNC remembers this USB\'s track for next time.' },
  name: { label: 'BY NAME', weak: true, help: 'Matched only because the track\'s title looks like the song\'s own name — a guess. LINK the track in DECK SYNC (or IMPORT REKORDBOX XML) to make it sure, or ARM the deck.' },
  length: { label: 'BY LENGTH', weak: true, help: 'Matched by its length alone: the player could not tell the title, and only this song has that length — a guess. LINK the track in DECK SYNC, or ARM the deck.' },
};

/** A TEST DECK's transport [0.59.6]: PLAY / PAUSE, CUE, ON AIR, MASTER, EJECT. */
function TestDeckControls({ d }: { d: DjDeck }) {
  if (!d.test) return null;
  const p = d.player;
  return (
    <span className="dv-test">
      <span className="dv-chip dv-test-tag" data-help-title="TEST DECK" data-help={`A set-list song played as player ${p} — no player behind it. DECK SYNC reads it like a CDJ: FOLLOW, the designators, the show clock, TIMECODE OUT and the DECK· routes all take it. A real player on ${p} takes the slot back.`}>TEST</span>
      <button className="dv-tbtn" onClick={() => playTestDeck(p, !d.playing)} data-help-title={d.playing ? 'PAUSE' : 'PLAY'} data-help={d.playing ? 'Pause the test deck where it is.' : 'Play the test deck from where it is (from the start at the song\'s end).'}>{d.playing ? '❚❚' : '▶'}</button>
      <button className="dv-tbtn" onClick={() => cueTestDeck(p)} data-help-title="CUE" data-help="Back to the song's start, paused — as CUE on a player.">CUE</button>
      <button className="dv-tbtn" onClick={() => ejectTestDeck(p)} data-help-title="EJECT" data-help={`Take the song off test deck ${p}: the slot is empty again.`}>⏏</button>
    </span>
  );
}

function DeckLane({ d, zoom, following }: { d: DjDeck; zoom: number; following: boolean }) {
  const scrollRef = useRef<HTMLCanvasElement>(null);
  const overRef = useRef<HTMLCanvasElement>(null);
  const timeRef = useRef<HTMLSpanElement>(null);
  const remainRef = useRef<HTMLSpanElement>(null);
  const beatRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const barRef = useRef<HTMLSpanElement>(null);
  const phraseRef = useRef<HTMLSpanElement>(null);
  const phrasePosRef = useRef<HTMLSpanElement>(null);
  const nextRef = useRef<HTMLSpanElement>(null);
  const tcRef = useRef<HTMLSpanElement>(null);
  const fps = useSettings((s) => s.set.fps);
  const trimMs = normalizeDeckSync(useSettings((s) => s.set.deckSync)).trimMs;
  useDeckArt((s) => s.rev);
  const match = useDeckSync((s) => s.matches[d.player] ?? null);
  const songs = useApp((s) => s.songs);
  useDeckVisuals((s) => s.rev);
  useEssentia((s) => s.songRev);
  const song = match ? songs[match.i] : null;
  // (a MIX deck's own song; the waveform itself is fetched by the engine as the decks change: deckWave.ensureDeckVisuals)
  const songId = deckSongId(d, match) ?? song?.id ?? null;
  const len = d.track.durationSec || d.trackLengthSec || 0;

  // one animation loop per lane: the playhead runs on between snapshots
  const live = useRef({ d, zoom, len, songId, song, fps, trimMs });
  live.current = { d, zoom, len, songId, song, fps, trimMs };
  useEffect(() => {
    let raf = 0;
    let shown = NaN;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const { d: deck, zoom: win, len: dur, songId: sid, song: sg, fps: rate, trimMs: trim } = live.current;
      const { snapAt } = useDeckSync.getState();
      const target = deckPositionNow(deck, snapAt, performance.now());
      // glide over small corrections from a new snapshot; a jump (cue, needle drop) moves at once
      shown = Number.isFinite(shown) && Math.abs(target - shown) < 0.12 ? shown + (target - shown) * 0.35 : target;
      const key = visualKeyFor(deck, sid);
      const v: DeckVisual | null = key ? visualFor(key) : null;
      const dpr = window.devicePixelRatio || 1;
      if (scrollRef.current) drawScroll(scrollRef.current, v, { windowSec: win, pos: shown, dpr }, { playing: deck.playing, accent: ACCENT });
      if (overRef.current) drawOverview(overRef.current, key ? overviewFor(key) : null, shown, dur || v?.durationSec || 0, dpr, ACCENT, win);
      if (timeRef.current) timeRef.current.textContent = fmt(shown);
      if (remainRef.current) remainRef.current.textContent = dur ? fmt(-(dur - shown)) : '';
      // the deck's show clock [0.59.0]: where its set-list song is in the show's timecode
      setText(tcRef.current, deckShowClock(shown, sg, trim, rate) ?? '');

      // the beat bar: the bar's beats lit in turn off the grid at the playhead, the bar and beat, rekordbox's phrase
      const st = beatState(v, shown);
      const inBar = st ? st.beatInBar : deck.beatInBar || 0;
      beatRefs.current.forEach((el, i) => {
        if (!el) return;
        const on = inBar === i + 1;
        if (el.classList.contains('on') !== on) el.classList.toggle('on', on);
      });
      setText(barRef.current, st && st.bar >= 1 ? `${st.bar}.${st.beatInBar}` : deck.beat ? `${Math.floor((deck.beat - 1) / 4) + 1}.${deck.beatInBar || 1}` : '—');
      const ph = phraseRef.current;
      if (ph) {
        const label = st?.phrase ? (st.inFill ? `${st.phrase.label} · FILL` : st.phrase.label).toUpperCase() : '';
        setText(ph, label);
        const col = st?.phrase ? skinVar(PHRASE_COLOURS[st.phrase.family]) : '';
        if (ph.style.background !== col) ph.style.background = col;
        ph.classList.toggle('from-grid', !!st?.phrase && !st.phrase.fromRekordbox);
      }
      setText(phrasePosRef.current, st?.phrase ? `${st.phraseBar}/${st.phraseBars}` : '');
      const nx = nextRef.current;
      if (nx) {
        setText(nx, st?.next ? `→ ${st.next.label.toUpperCase()} IN ${barsBeats(st.toNext, st.beatsInBar)}` : '');
        nx.classList.toggle('soon', !!st?.next && st.toNext <= st.beatsInBar && st.toNext > 0);
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  const key = visualKeyFor(d, songId);
  const drawn = key ? (visualFor(key)?.source === 'player' ? `${(visualFor(key)?.style ?? '').toUpperCase()} · FROM THE PLAYER` : 'FROM STRUKTURE’S ANALYSIS') : '';
  const source = d.mix ? `HEARD IN THE MIX · MATCH ${d.mix.score.toFixed(2)}${drawn ? ` · ${drawn}` : ''}` : drawn;
  const title = d.track.title ? (d.track.artist ? `${d.track.artist} — ${d.track.title}` : d.track.title)
    : d.track.rekordboxId || d.trackLengthSec ? (d.track.state === 'fetching' ? 'reading the track…' : `track ${d.track.rekordboxId || ''} ${d.track.slot ? `· ${slotName(d.track.slot)}` : ''}`)
    : 'no track loaded';
  return (
    <div className={`dv-deck dv-withfader${following ? ' following' : ''}`}>
      {!d.mix && d.player <= DECK_SLOTS && <DeckFader d={d} />}
      <div className="dv-main">
      <div className="dv-head">
        <div
          className={`dv-num${d.mix ? ' dv-num-mix' : ''}`}
          data-help-title={d.mix ? deckLabel(d.player) : `Player ${d.player}`}
          data-help={d.mix
            ? `${d.mix.lead ? 'The song DECK SYNC › MIX hears leading the mix' : 'A second song MIX hears in a blend'} — its position and speed come from its sound.${following ? ' DECK SYNC follows it now.' : ''}`
            : `${d.name || 'Player'}${d.ip ? ` at ${d.ip}` : ''}.${following ? ' DECK SYNC follows this deck now.' : ''}`}
        >{deckLabel(d.player)}</div>
        {!d.mix && <SlotMarks player={d.player} following={following} />}
        {!d.mix && d.player <= DECK_SLOTS && <SlotName player={d.player} />}
        <span className={`dv-chip${d.playing ? ' dv-on-play' : ''}`}>{d.playing ? 'PLAY' : 'PAUSE'}</span>
        {!d.mix && (d.test
          ? <span className={`dv-chip dv-click${d.onAir ? ' dv-on-air' : ''}`} onClick={() => setTestOnAir(d.player, !d.onAir)} data-help-title="ON AIR" data-help="The test deck's channel fader: ON AIR follows a deck that is on air and playing. Click to open or close it.">ON AIR</span>
          : <span className={`dv-chip${d.onAir ? ' dv-on-air' : ''}`}>ON AIR</span>)}
        {!d.mix && (d.test
          ? <span className={`dv-chip dv-click${d.master ? ' dv-on-master' : ''}`} onClick={() => setTestMaster(d.player)} data-help-title="MASTER" data-help="Make this test deck the tempo master (the other test decks give it up): FOLLOW MASTER follows it.">MASTER</span>
          : <span className={`dv-chip${d.master ? ' dv-on-master' : ''}`}>MASTER</span>)}
        <TestDeckControls d={d} />
        {(() => {
          const art = artFor(d.track?.trackKey);
          return art
            ? <img className="dv-art" src={art} alt="" data-help-title="Album art" data-help="The cover rekordbox keeps with this track, read from the player." />
            : <span className="dv-art dv-art-none" data-help-title="No album art" data-help="The player has no cover for this track (or has not sent it yet)." />;
        })()}
        <span className="dv-title">{title}</span>
        <span className="dv-stat">{d.effectiveBpm ? d.effectiveBpm.toFixed(2) : '—'} <em>BPM</em></span>
        <span className="dv-stat">{d.pitchPercent >= 0 ? '+' : ''}{d.pitchPercent.toFixed(2)} <em>%</em></span>
        {d.track.key && <span className="dv-stat">{d.track.key}</span>}
        <DeckSave d={d} />
        <DeckAdopt d={d} />
      </div>
      <div className="dv-beatbar">
        <span className="dv-beats" onContextMenu={deckRouteMenu(d.player, 'beat')} data-help-title="Beats" data-help={`The bar's beats, lit in turn — the downbeat in pink — off the track's beat grid at the playhead, so they move with the waveform. Right-click to make a route from ${deckSourceName(d.player, 'beat')} (0–1 through each beat) or another of this deck's sources.`}>
          {[0, 1, 2, 3].map((i) => <span key={i} ref={(el) => { beatRefs.current[i] = el; }} className={`dv-b${i === 0 ? ' one' : ''}`} />)}
        </span>
        <span ref={barRef} className="dv-barbeat" onContextMenu={deckRouteMenu(d.player, 'bar')} data-help-title="Bar . beat" data-help={`The bar and the beat in it, counted from the track's first downbeat. Right-click to make a route from ${deckSourceName(d.player, 'bar')} (0–1 through each bar) or another of this deck's sources.`}>—</span>
        <span ref={phraseRef} className="dv-phrase" data-help-title="Phrase" data-help="rekordbox's phrase at the playhead — Intro, Up, Down, Chorus, Verse, Bridge, Outro — as the DJ's rekordbox analysed it; FILL while its fill-in plays. A track without rekordbox phrases counts 16-bar phrases instead." />
        <span ref={phrasePosRef} className="dv-phrasepos" data-help-title="Bar of the phrase" data-help="The bar the playhead is in, of the phrase's bars." />
        <span ref={nextRef} className="dv-next" data-help-title="Next phrase" data-help="The next phrase and how far off it is, in bars.beats — it lights up in its last bar." />
      </div>
      <canvas ref={scrollRef} className="dv-scroll" onContextMenu={deckRouteMenu(d.player, 'level')} data-help-title={`${deckLabel(d.player)} waveform`}
        data-help={`The track's waveform around ${deckLabel(d.player)}'s playhead. Right-click to make an OSC, MIDI CC, MIDI NOTE or DMX route from ${deckSourceName(d.player, 'level')} — or its LOW, MID, HIGH, HIT, BEAT or BAR — at this deck's playhead.`} />
      <div className="dv-foot">
        <span ref={timeRef} className="dv-time">--:--.-</span>
        <canvas ref={overRef} className={`dv-over${d.test ? ' dv-seek' : ''}`} onContextMenu={deckRouteMenu(d.player, 'level')} data-help-title={`${deckLabel(d.player)} overview`}
          onClick={d.test ? (e) => { const r = e.currentTarget.getBoundingClientRect(); if (len > 0 && r.width > 0) seekTestDeck(d.player, ((e.clientX - r.left) / r.width) * len); } : undefined}
          data-help={`The whole track, with the playhead and the part the waveform above shows.${d.test ? ' Click to move the test deck\'s playhead there.' : ''} Right-click to make a route from ${deckSourceName(d.player, 'level')} or another of this deck's sources.`} />
        <span ref={remainRef} className="dv-remain" />
      </div>
      <div className="dv-sub">
        {song && (
          <span className={`dv-tc${following ? ' out' : ''}`} data-help-title="Show clock"
            data-help={`Where this deck is in the show's timecode: its position in “${song.name}” (DECK SYNC's TRIM added) plus the song's TC offset${song.tcOffset && song.tcOffset !== '00:00:00:00' ? `, ${song.tcOffset}` : ' — none set, so it counts from 00:00:00:00 (set list ⋯ › Set TC offset)'}. ${following ? 'DECK SYNC follows this deck: this is the clock TIMECODE OUT sends now (the TIMECODE panel shows each output).' : 'TIMECODE OUT carries it once DECK SYNC follows this deck.'}`}>
            <span ref={tcRef} className="dv-tcd" />{following && <em>→ TIMECODE OUT</em>}
          </span>
        )}
        {song ? <span className="dv-song">♪ {song.name}</span> : d.track.rekordboxId || d.trackLengthSec ? <span className="dv-nosong">not in the set list</span> : null}
        {(() => {
          const tag = match ? HOW_TAG[match.how] : undefined;
          return tag ? <span className={`dv-how${tag.weak ? ' weak' : ''}`} data-help-title={tag.label} data-help={tag.help}>{tag.label}</span> : null;
        })()}
        {!d.mix && d.player <= DECK_SLOTS && <ArmControl player={d.player} hasTrack={!!(d.test || d.track.rekordboxId || d.trackLengthSec)} known={!!match && match.how !== 'armed'} />}
        <span className="dv-source">{source || (d.track.state === 'fetching' ? 'reading the waveform from the player…' : d.track.rekordboxId ? 'no waveform from the player — link the track to a set-list song to show its analysis' : '')}</span>
        {songId && (essSong(songId)
          ? <span className="dv-ess" data-help-title="ESSENTIA" data-help="This song has its ESSENTIA analysis: the deck's Essentia sources in ROUTING (DECK·KEY, DECK·ONSET, DECK·MOMENTARY …) follow it at this deck's playhead.">ESSENTIA</span>
          : <span className="dv-ess-no" data-help-title="No ESSENTIA analysis" data-help="ESSENTIA has not analysed this song: the deck's Essentia sources give what the player tells (PLAYER FALLBACK — rekordbox's hits, grid, tempo and key, its waveform's level and bands), the rest read 0 — ESSENTIA › SONG › ANALYZE ALL for all of them.">NO ESSENTIA</span>)}
        {d.positionKnown === false && <span className="dv-warn">no playhead for this track</span>}
        {(d.seenAgeMs ?? 0) > 1000 && <span className="dv-warn">not heard for {((d.seenAgeMs ?? 0) / 1000).toFixed(1)} s</span>}
      </div>
      </div>
    </div>
  );
}

export function DeckViewerCaption() {
  const snap = useDeckSync((s) => s.snap);
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const playing = (snap?.decks ?? []).filter((d) => d.playing).length;
  const tests = (snap?.decks ?? []).filter((d) => d.test).length;
  return <span className="pcap small">{!cfg.on && !cfg.mix ? (tests ? `${tests} TEST DECK${tests === 1 ? '' : 'S'} · ${playing} PLAYING` : 'DECK SYNC OFF') : `${snap?.decks.length ?? 0} DECKS · ${playing} PLAYING`}</span>;
}

/**
 * M, A and B [0.59.6]: M is what DECK SYNC follows — designator A or B, MASTER, ON AIR, MIX, or INTERNAL (FOLLOW off: the
 * transport is yours). A and B each hold a deck: AUTO takes the first deck that connects (a test deck counts) and keeps
 * it while it stays; a number pins that player whatever the decks do.
 */
function DesignatorBar() {
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const des = useDeckSync((s) => s.designated);
  const out = followOutput(cfg);
  const OUTS: { o: Exclude<FollowOutput, 'player'>; label: string; help: string }[] = [
    { o: 'a', label: `A${des.a ? ` · ${des.a}` : ''}`, help: `Follow the deck designator A holds${des.a ? ` — deck ${des.a} now` : ' — none connected yet'}.` },
    { o: 'b', label: `B${des.b ? ` · ${des.b}` : ''}`, help: `Follow the deck designator B holds${des.b ? ` — deck ${des.b} now` : ' — none connected yet'}.` },
    { o: 'master', label: 'MASTER', help: 'Follow the tempo master deck — the DJ hands it to the deck that takes the mix.' },
    { o: 'onair', label: 'ON AIR', help: 'Follow the deck playing on air: it stays on that deck through a blend and moves on when that deck stops or its fader closes (needs a DJM on the network; without one, the tempo master).' },
    ...(cfg.mix ? [{ o: 'mix' as const, label: 'MIX', help: 'Follow the song LISTEN TO THE MIX hears leading the mix.' }] : []),
    { o: 'internal', label: 'INTERNAL', help: 'Follow no deck: the transport is yours — StruKture plays, and TIMECODE OUT sends, what you play.' },
  ];
  const pick = (which: 'a' | 'b') => {
    const set = which === 'a' ? cfg.deckA : cfg.deckB;
    const now = which === 'a' ? des.a : des.b;
    return (
      <span className="dv-desig">
        <span className="dv-mark" data-help-title={`Designator ${which.toUpperCase()}`} data-help={`${which.toUpperCase()} holds one deck. AUTO: the first deck that connects (a test deck counts), kept while it stays — then the next. A number pins that player, whatever the decks do.`}>{which.toUpperCase()}</span>
        <div className={`tc-follow${set === 0 ? ' on' : ''}`} onClick={() => setDesignator(which, 0)} data-help-title="AUTO" data-help={`${which.toUpperCase()} takes the first deck that connects and keeps it while it stays.${set === 0 ? (now ? ` Deck ${now} now.` : ' No deck connected yet.') : ''}`}>AUTO{set === 0 && now ? ` → ${now}` : ''}</div>
        {Array.from({ length: DECK_SLOTS }, (_, i) => i + 1).map((p) => (
          <div key={p} className={`tc-follow dv-pin${set === p ? ' on' : ''}`} onClick={() => setDesignator(which, p)} data-help-title={`${which.toUpperCase()} = deck ${p}`} data-help={`Pin ${which.toUpperCase()} to player ${p}, whatever the decks do.`}>{p}</div>
        ))}
      </span>
    );
  };
  return (
    <div className="dv-bar dv-desigbar">
      <span className="dv-mark m" data-help-title="M — what StruKture follows" data-help="What DECK SYNC follows: the transport plays that deck's song, so TIMECODE OUT, ROUTING and every app following StruKture — LightAct, Resolume, TouchDesigner … — follow it.">M</span>
      {OUTS.map(({ o, label, help }) => (
        <div key={o} className={`tc-follow${out === o ? ' on' : ''}`} onClick={() => setFollowOutput(o)} data-help-title={label} data-help={help}>{label}</div>
      ))}
      {out === 'player' && <span className="dv-h" data-help-title="PLAYER" data-help="DECK SYNC follows one player, set in DECK SYNC.">PLAYER {cfg.player}</span>}
      <span className="dv-gap" />
      {pick('a')}
      {pick('b')}
    </div>
  );
}

/**
 * A slot no deck is on [0.59.6]: its number and name, the deck it last heard greyed (HOLD THE LAST TRACK, until CLEAR or a
 * player comes back), and LOAD TRACK — a set-list song played here as this player, to test the chain without one.
 */
function EmptySlot({ player, held }: { player: number; held: { deck: DjDeck; at: number } | null }) {
  const songs = useApp((s) => s.songs);
  const [why, setWhy] = useState('');
  const playable = songs.filter((s) => !s.filler && !s.missing && (s.dur ?? 0) > 0);
  const title = held ? (held.deck.track.title ? (held.deck.track.artist ? `${held.deck.track.artist} — ${held.deck.track.title}` : held.deck.track.title) : 'no track') : '';
  return (
    <div className={`dv-deck dv-slot${held ? ' held' : ''}`}>
      <div className="dv-head">
        <div className="dv-num" data-help-title={`Player ${player}`} data-help={`The slot for player ${player}: a player that joins the Pro DJ Link network as ${player} shows here.`}>{player}</div>
        <SlotMarks player={player} following={false} />
        <SlotName player={player} />
        {held
          ? <span className="dv-held" data-help-title="Last heard" data-help={`Player ${player} left the network at ${new Date(held.at).toLocaleTimeString()}. This is what it had: the track and where it stopped — kept until the player comes back, or CLEAR.`}>
              LAST HEARD {new Date(held.at).toLocaleTimeString()} · {title} · stopped at {fmt(held.deck.positionSec)}
            </span>
          : <span className="dv-noplayer">no player</span>}
        {held && <button className="dv-tbtn" onClick={() => clearLastSeen(player)} data-help-title="CLEAR" data-help="Forget what this slot last heard.">CLEAR</button>}
        <select className="dv-load" value="" onChange={(e) => { const id = e.target.value; if (id) setWhy(loadTestDeck(player, id) ?? ''); }}
          data-help-title="LOAD TRACK" data-help={`Load a set-list song onto slot ${player} as a TEST DECK: it plays here as player ${player}, and DECK SYNC reads it like a CDJ — FOLLOW, the designators, the show clock, TIMECODE OUT and the DECK· routes — so the whole chain to LightAct or any app following StruKture can be tried with no player connected.`}>
          <option value="">LOAD TRACK…</option>
          {playable.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {why && <span className="dv-warn">{why}</span>}
        <ArmControl player={player} hasTrack={false} known={false} />
      </div>
    </div>
  );
}

/** ARM FROM SET LIST and AUTO ARM [0.59.10] on DECK VIEWER's bar. */
function ArmBar() {
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const decks = useDeckSync((s) => (s.snap?.decks ?? []).filter((d) => !d.mix && d.player <= DECK_SLOTS).length);
  return (
    <>
      <button className="dv-tbtn dv-armfill" disabled={!decks} onClick={() => armFromSetList()}
        data-help-title="ARM FROM SET LIST"
        data-help={decks
          ? 'Arm the set list\'s next songs, one a deck, on the decks FOLLOW does not follow — in turn from the deck after the followed one (with two decks, the other one), starting after the song playing. Before the show, every deck from the set list\'s active song, lowest number first. Each arm is one-shot and gives way to a track that is clearly another song.'
          : 'No deck on the network yet: ARM FROM SET LIST arms the decks that are there. ARM… on a slot arms an empty one.'}>ARM FROM SET LIST</button>
      <div className={`tc-follow${cfg.armAuto ? ' on' : ''}`} onClick={() => setArmAuto(!cfg.armAuto)}
        data-help-title="AUTO ARM"
        data-help={`${cfg.armAuto ? 'On' : 'Off'}: each time FOLLOW takes another song, the decks it does not follow are armed with the set list's next songs — the running order is the plan. A track that is clearly another song still plays that song, and the deck's arm says so.`}>AUTO ARM</div>
    </>
  );
}

export function DeckViewerPanel() {
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const snap = useDeckSync((s) => s.snap);
  const following = useDeckSync((s) => s.following);
  const lastSeen = useDeckSync((s) => s.lastSeen);
  const [zoom, setZoom] = useState<number>(8);
  const layout = usePrefs((s) => s.deckViewerLayout);
  const decks = snap?.decks ?? [];
  const off = !cfg.on && !cfg.mix;
  return (
    <div className="dv-body">
      <div className="dv-bar">
        <span className="dv-h">ZOOM</span>
        {ZOOMS.map((z) => (
          <div key={z} className={`tc-follow${zoom === z ? ' on' : ''}`} data-help-title={`Show ${z} seconds`} data-help={`The scrolling waveforms show ${z} seconds around each playhead (${z / 2} s played, ${z / 2} s to come).`} onClick={() => setZoom(z)}>{z} S</div>
        ))}
        <label className="dv-ahead" data-help-title="AHEAD" data-help="The DECK· sources in ROUTING (DECK·LOW, MID, HIGH, LEVEL, HIT, BEAT, BAR) read each deck’s waveform this many milliseconds ahead of its playhead — to make up for a projector’s or an LED processor’s delay, so the light lands with the sound. 0 = at the playhead.">
          <span className="dv-h">AHEAD</span>
          <input type="number" min={0} max={1000} step={10} value={cfg.waveAheadMs} onChange={(e) => setDeckSync({ waveAheadMs: Math.max(0, Math.min(1000, Math.round(Number(e.target.value) || 0))) }, 'DECK· AHEAD')} />
          <em>ms</em>
        </label>
        <span className="dv-h dv-gap">LAYOUT</span>
        {(['list', 'grid'] as const).map((l) => (
          <div key={l} className={`tc-follow${layout === l ? ' on' : ''}`} onClick={() => setDeckViewerLayout(l)}
            data-help-title={l === 'list' ? 'LIST' : 'GRID'}
            data-help={l === 'list' ? 'The decks one under another, each the panel\'s full width.' : 'The decks side by side, two (or more, in a wide panel) a row — to see four players at once.'}>{l.toUpperCase()}</div>
        ))}
        {(() => {
          // CLEAR DECKS [0.59.8]: the test decks and the slots' last-heard tracks, in one press
          const c = clearableDecks();
          const none = !c.tests && !c.held;
          return (
            <button className="dv-tbtn dv-clear" disabled={none} onClick={() => clearDecks()}
              data-help-title="CLEAR DECKS"
              data-help={none
                ? 'Nothing to clear: no test deck is loaded and no slot is keeping a player\'s last track.'
                : `Eject every test deck (${c.tests}) and forget every slot's last-heard track (${c.held}) — for when the real players are on the network. The players themselves are not touched. A player that joins on a test deck's number ejects that test deck on its own.`}>CLEAR DECKS</button>
          );
        })()}
        <ArmBar />
        <div style={{ flex: 1 }} />
        <span className="dv-status">{!isNative() ? 'the decks need the desktop app' : cfg.on ? (snap?.message || '') : cfg.mix ? 'listening to the mix' : ''}</span>
      </div>
      <DesignatorBar />
      {off && (
        <div className="dv-empty dv-empty-slim">
          DECK SYNC is off: the slots below fill as players join the Pro DJ Link network — or LOAD TRACK puts a set-list song on one to test the chain.
          <button className="ds-btn" data-help-title="SWITCH DECK SYNC ON" data-help="Join the Pro DJ Link network so the players show up here. FOLLOW stays as it is set in DECK SYNC." onClick={() => setDeckSync({ on: true }, 'DECK SYNC')}>SWITCH DECK SYNC ON</button>
        </div>
      )}
      <div className={`dv-list${layout === 'grid' ? ' grid' : ''}`}>
        {Array.from({ length: DECK_SLOTS }, (_, i) => i + 1).map((p) => {
          const d = decks.find((x) => x.player === p && !x.mix);
          if (d) return <DeckLane key={p} d={d} zoom={zoom} following={following === p} />;
          return <EmptySlot key={p} player={p} held={lastSeen[p] ?? null} />;
        })}
        {decks.filter((d) => d.mix || d.player > DECK_SLOTS).map((d) => <DeckLane key={d.player} d={d} zoom={zoom} following={following === d.player} />)}
      </div>
    </div>
  );
}
