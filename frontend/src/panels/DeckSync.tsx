import { useEffect, useRef, useState } from 'react';
import { isNative } from '@/bridge/juce';
import { useSettings } from '@/settings/settings';
import { normalizeDeckSync } from '@/settings/deckSyncConfig';
import { normalizeAbletonLink } from '@/settings/abletonLinkConfig';
import { useApp } from '@/store/app';
import { deckLabel, slotName, type DjDeck } from '@/engine/deckMatch';
import { applyRekordboxGrid, importRekordboxXml, importRekordboxXmlText, linkSongToDeck, refreshInterfaces, setDeckSync, unlinkSong, useDeckSync } from '@/engine/deckSync';
import { defaultFillerIndex } from '@/engine/fillers';
import { setFillerFallback } from '@/engine/fillerEdits';
import { mixLine, runMixTest, useMixListen } from '@/engine/mixListen';
import { linkAt, linkLine, setAbletonLink, useAbletonLink } from '@/engine/abletonLink';
import { refreshRtDevices, rtSourceOpts, setRtSource, startRealtimeCapture, useRealtime } from '@/engine/realtime';
import './deckSync.css';

const fmtTime = (s: number): string => {
  if (!Number.isFinite(s) || s < 0) return '--:--.---';
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, '0')}:${(s - m * 60).toFixed(3).padStart(6, '0')}`;
};
const fmtPitch = (p: number): string => `${p >= 0 ? '+' : ''}${p.toFixed(2)} %`;

const HOW: Record<string, string> = { linked: 'linked', title: 'rekordbox title', name: 'song name', length: 'length only', heard: 'its sound in the mix', test: 'a test deck', armed: 'ARM (DECK VIEWER)' };

function trackLine(d: DjDeck): string {
  const t = d.track;
  if (t.title) return t.artist ? `${t.artist} — ${t.title}` : t.title;
  if (!t.rekordboxId && !d.trackLengthSec) return 'no track loaded';
  if (t.state === 'fetching') return 'reading track details…';
  return t.error || `track ${t.rekordboxId}${t.slot ? ` on ${slotName(t.slot)}` : ''}`;
}

function timingLabel(d: DjDeck): { text: string; help: string } {
  if (d.mix) return d.mix.link
    ? { text: 'HEARD + LINK', help: 'Timed by its sound — DECK SYNC › MIX matched the last seconds of the mix against the song’s analysis — with every tempo move the DJ software shares over Ableton Link applied the moment it happens.' }
    : { text: 'HEARD', help: 'Timed by its sound: DECK SYNC › MIX matched the last seconds of the mix against the song’s analysis — the position and the speed come from that, re-measured twice a second.' };
  if (d.precise) return { text: 'POSITION', help: 'Timed by the player’s own playhead (CDJ-3000 absolute position, every 30 ms): millisecond-exact, also while paused, looping or scratching.' };
  if (d.gridTimed) return { text: 'GRID', help: 'Timed by beats on rekordbox’s beat grid (read from the player): exact on every beat, interpolated at the pitch between beats.' };
  return { text: 'BEATS', help: 'Timed by the beat counter and the BPM only — no beat grid could be read for this track, so the position can be off by part of a beat. Joining the network (player 1-4) lets StruKture read the grid.' };
}

function DeckRow({ d, following }: { d: DjDeck; following: boolean }) {
  const songs = useApp((s) => s.songs);
  const match = useDeckSync((s) => s.matches[d.player] ?? null);
  const timing = timingLabel(d);
  const len = d.track.durationSec || d.trackLengthSec;
  const label = deckLabel(d.player);
  return (
    <div className={`ds-deck${following ? ' following' : ''}${d.mix ? ' ds-heard' : ''}`}>
      <div
        className="ds-player"
        data-help-title={d.mix ? label : `Player ${d.player}`}
        data-help={d.mix
          ? `${d.mix.lead ? 'The song DECK SYNC › MIX hears leading the mix.' : 'A second song MIX hears at the same time — the other deck of a blend.'} Match ${d.mix.score.toFixed(2)} (1 = the song itself), ${d.mix.margin.toFixed(2)} ahead of any other song.${following ? ' DECK SYNC follows it now.' : ''}`
          : `${d.name || 'Player'} at ${d.ip || 'an unknown address'}.${following ? ' DECK SYNC follows this deck now.' : ''}`}
      >{label}</div>
      <div className="ds-main">
        <div className="ds-line1">
          <span className={`ds-chip${d.playing ? ' ds-chip-play' : ''}`}>{d.playing ? 'PLAY' : 'PAUSE'}</span>
          {!d.mix && <span className={`ds-chip${d.onAir ? ' ds-chip-air' : ''}`} title={d.onAirFromMixer ? 'on air according to the mixer’s channel faders' : 'the player’s own on-air flag (set when a DJM reports it)'}>ON AIR</span>}
          {!d.mix && <span className={`ds-chip${d.master ? ' ds-chip-master' : ''}`}>MASTER</span>}
          {d.mix && <span className="ds-chip ds-chip-heard">MATCH {d.mix.score.toFixed(2)}</span>}
          <span className="ds-track">{trackLine(d)}</span>
        </div>
        <div className="ds-line2">
          <span className="ds-pos">{fmtTime(d.positionSec)}{len ? ` / ${fmtTime(len)}` : ''}</span>
          <span>{d.effectiveBpm ? `${d.effectiveBpm.toFixed(2)} BPM` : '— BPM'}</span>
          <span>{fmtPitch(d.pitchPercent)}</span>
          <span className="ds-timing" data-help-title={`Timing: ${timing.text}`} data-help={timing.help}>{timing.text}</span>
          <span className="ds-name">{d.name}</span>
        </div>
      </div>
      <div className="ds-song">
        {match
          ? <span className="ds-matched" title={`matched by ${HOW[match.how]}`}>♪ {songs[match.i]?.name ?? '?'}</span>
          : <span className="ds-unmatched">not in the set list</span>}
        {!d.mix && <select
          className="ds-link"
          value=""
          data-help-title="LINK to a song"
          data-help="Tell StruKture which set-list song this deck’s track is. The link is saved with the song (and in the song library), so the next time this track is loaded — from this USB or the same rekordbox collection — DECK SYNC plays the right song."
          onChange={(e) => { if (e.target.value !== '') linkSongToDeck(Number(e.target.value), d.player); }}
          disabled={!d.track.rekordboxId && !d.trackLengthSec}
        >
          <option value="">LINK ▾</option>
          {songs.map((s, i) => (s.filler ? null : <option key={s.id} value={i}>{s.name}</option>))}
        </select>}
      </div>
    </div>
  );
}

/** inputs that carry the mix: bit n = input n + 1 */
const MIX_INPUTS: { v: number; name: string }[] = [
  { v: 0, name: 'ALL' }, { v: 3, name: '1+2' }, { v: 12, name: '3+4' }, { v: 48, name: '5+6' }, { v: 192, name: '7+8' }, { v: 1, name: '1' }, { v: 2, name: '2' },
];

/** The bar's beats with the session's current one lit, run on between reads at the session tempo. */
function LinkBeat({ quantum }: { quantum: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const { state, at } = useAbletonLink.getState();
      const el = ref.current;
      if (!el || !state) return;
      const beat = Math.floor(linkAt(state, at, performance.now()).phase);
      el.querySelectorAll('i').forEach((d, i) => d.classList.toggle('on', i === beat));
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return (
    <div ref={ref} className="ds-linkbeat" data-help-title="Bar phase" data-help={`Where the Ableton Link session is in its ${quantum}-beat bar, beat by beat — the phase every app in the session shares.`}>
      {Array.from({ length: quantum }, (_, i) => <i key={i} />)}
    </div>
  );
}

function AbletonLinkSection() {
  const cfg = normalizeAbletonLink(useSettings((s) => s.set.abletonLink));
  const state = useAbletonLink((s) => s.state);
  const error = useAbletonLink((s) => s.error);
  return (
    <div className="ds-mix">
      <div className="ds-links-head">
        <span className="ds-h">ABLETON LINK</span>
        <label className="ds-opt">
          <div
            className={`mini-toggle${cfg.on ? ' on' : ''}`}
            data-help-title="Ableton Link"
            data-help="Enabled: StruKture joins the Ableton Link session on this network — Serato DJ Pro, Traktor, Ableton Live, Resolume, TouchDesigner and every other app with Link on. FOLLOW listens to the session; LEAD makes StruKture’s playing song its clock."
            onClick={() => setAbletonLink({ on: !cfg.on }, cfg.on ? 'Ableton Link disabled' : 'Ableton Link enabled')}
          ><div /></div>
          {cfg.on ? 'ENABLED' : 'DISABLED'}
        </label>
        <div
          className={`tc-follow${cfg.mode === 'follow' ? ' on' : ''}`}
          data-help-title="FOLLOW"
          data-help="StruKture only listens: the session’s tempo and beat show here, and DECK SYNC › MIX takes every tempo move the DJ software shares (Serato and Traktor share their master deck) the moment it happens. StruKture never changes the session’s tempo or beat."
          onClick={() => setAbletonLink({ mode: 'follow' }, 'Ableton Link follows')}
        >FOLLOW</div>
        <div
          className={`tc-follow${cfg.mode === 'lead' ? ' on' : ''}`}
          data-help-title="LEAD"
          data-help="StruKture’s playing song is the session’s clock: its tempo (the BPM / BEAT GRID at the playhead × the playback rate) and its bars — beat 1 of the session is a downbeat of the song. For the VJ, lighting and visual apps on Link; not with a DJ’s software in the session, which sets its own tempo."
          onClick={() => setAbletonLink({ mode: 'lead' }, 'Ableton Link leads')}
        >LEAD</div>
        <div
          className={`tc-follow${cfg.startStop ? ' on' : ''}`}
          data-help-title="START/STOP"
          data-help="Share play and stop with the apps in the session that sync it too. LEAD: StruKture’s play and pause start and stop them. FOLLOW: shows whether the session plays."
          onClick={() => setAbletonLink({ startStop: !cfg.startStop }, 'Ableton Link start / stop')}
        >START/STOP</div>
        {cfg.on && state?.built && <LinkBeat quantum={state.quantum || cfg.quantum} />}
      </div>
      <div className="ds-status">{linkLine(state, cfg, error)}</div>
    </div>
  );
}

function MixSection() {
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const mix = useMixListen();
  const capturing = useRealtime((s) => s.capturing);
  const source = useRealtime((s) => s.source);
  const device = useRealtime((s) => s.snapshot?.deviceName);
  useRealtime((s) => s.rev);
  const test = mix.test;
  return (
    <div className="ds-mix">
      <div className="ds-links-head">
        <span className="ds-h">MIX</span>
        <label className="ds-opt">
          <div className={`mini-toggle${cfg.mix ? ' on' : ''}`} data-help-title="LISTEN TO THE MIX" data-help="For decks that do not speak Pro DJ Link — Serato, Traktor, turntables, a DJ with their own laptop. Feed the mixer’s booth or record out into an input of this computer (the REALTIME capture): StruKture compares what it hears with every analysed set-list song and follows the one playing — where in it and how fast — as the deck MIX. Nothing is installed on the DJ’s gear." onClick={() => setDeckSync({ mix: !cfg.mix }, 'DECK SYNC listens to the mix')}><div /></div>
          LISTEN TO THE MIX
        </label>
        <label className="ds-opt">CAPTURE
          <select value={source} data-help-title="Capture input" data-help="Where the mix comes in: the audio interface the mixer’s booth or record out is plugged into. The same input the REALTIME panel captures — changing it here changes it there." onFocus={() => void refreshRtDevices()} onChange={(e) => setRtSource(e.target.value)}>
            {rtSourceOpts().map((o) => <option key={o.v} value={o.v}>{o.name}</option>)}
          </select>
        </label>
        <label className="ds-opt">INPUTS
          <select value={cfg.mixChannels} data-help-title="Inputs that carry the mix" data-help="Which inputs of the capture make the mix StruKture listens to (they are averaged). ALL is right for a stereo booth out; pick the pair when the interface also carries other things — a timecode line, a microphone." onChange={(e) => setDeckSync({ mixChannels: Number(e.target.value) }, 'DECK SYNC mix inputs')}>
            {MIX_INPUTS.map((o) => <option key={o.v} value={o.v}>{o.name}</option>)}
            {!MIX_INPUTS.some((o) => o.v === cfg.mixChannels) && <option value={cfg.mixChannels}>custom</option>}
          </select>
        </label>
        {cfg.mix && !capturing && <button className="ds-btn" data-help-title="START LISTENING" data-help="Start the REALTIME capture on the input above so MIX can hear the mixer." onClick={() => void startRealtimeCapture()}>START LISTENING</button>}
        <button className="ds-btn" disabled={!!test?.running} data-help-title="MIX TEST" data-help="Make a two-minute DJ mix out of the set list’s own songs — pitched up and down, blended with the bass cut, a hot cue, a hard cut — and run it through exactly what MIX does live. It says how fast each song is found, how close the position is and whether any song was mistaken for another. Nothing plays; it needs no mixer." onClick={() => void runMixTest()}>{test?.running ? 'TESTING…' : 'MIX TEST'}</button>
      </div>
      {cfg.mix && <div className="ds-status">{capturing ? `${device ? `${device} · ` : ''}${mixLine(mix)}` : mix.status || 'the capture is off'}</div>}
      {cfg.mix && mix.unknown.length > 0 && <div className="ds-status ds-warn">{mix.unknown.length} song{mix.unknown.length === 1 ? '' : 's'} not analysed — MIX cannot hear {mix.unknown.length === 1 ? 'it' : 'them'}: {mix.unknown.slice(0, 4).join(', ')}{mix.unknown.length > 4 ? ', …' : ''}</div>}
      {test && (test.note || test.lines.length > 0) && (
        <div className="ds-mixtest">
          {test.note && <div className="ds-note">{test.note}</div>}
          {test.lines.map((l, i) => <div key={i} className="ds-mixtest-line">{l}</div>)}
        </div>
      )}
    </div>
  );
}

function NetworkSettings() {
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const interfaces = useDeckSync((s) => s.interfaces);
  useEffect(() => { void refreshInterfaces(); }, []);
  return (
    <div className="ds-net">
      <label className="ds-opt">
        <div className={`mini-toggle${cfg.join ? ' on' : ''}`} data-help-title="JOIN the network" data-help="On: StruKture joins the Pro DJ Link network as a player — players only send their status to devices that announce themselves, and the track details come from the players only to a player number. It takes a number no player holds and gives it up the moment a real player claims it. Off: listen only (StruKture sends nothing; most players then send it nothing)." onClick={() => setDeckSync({ join: !cfg.join }, 'DECK SYNC join the network')}><div /></div>
        JOIN
      </label>
      <label className="ds-opt">PLAYER №
        <select value={cfg.linkId} data-help-title="StruKture’s player number" data-help="AUTO takes a free number (4, 3, 2, 1 first — the players count up from 1 — then 5 and 6 on CDJ-3000 networks). Track details need a number from 1 to 4 on older players. A fixed number that a player already holds is never taken: StruKture then only listens." onChange={(e) => setDeckSync({ linkId: Number(e.target.value) }, 'DECK SYNC player number')}>
          <option value={0}>AUTO</option>
          {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      {/* BACKUP [0.43.0]: the adapter is this computer's — a STANDBY picks its own (data-standby-ok) */}
      <label className="ds-opt" data-standby-ok="">ADAPTER
        <select value={cfg.iface} data-help-title="Network adapter" data-help="AUTO uses the adapter on the same subnet as the players. Pick one when this computer has several networks (show LAN, Wi-Fi, a USB link to an XDJ)." onChange={(e) => setDeckSync({ iface: e.target.value }, 'DECK SYNC adapter')} onFocus={() => void refreshInterfaces()}>
          <option value="">AUTO</option>
          {interfaces.map((n) => <option key={n.ip} value={n.ip}>{n.name} · {n.ip}</option>)}
          {cfg.iface && !interfaces.some((n) => n.ip === cfg.iface) && <option value={cfg.iface}>{cfg.iface} (not up)</option>}
        </select>
      </label>
      <label className="ds-opt">
        <div className={`mini-toggle${cfg.metadata ? ' on' : ''}`} data-help-title="TRACK DETAILS" data-help="Read each loaded track’s title, artist, length and beat grid from the player it was loaded from — the rekordbox analysis the DJ prepared. Matching a deck to a song by title and timing older players between beats need it." onClick={() => setDeckSync({ metadata: !cfg.metadata }, 'DECK SYNC track details')}><div /></div>
        TRACK DETAILS
      </label>
    </div>
  );
}

function SongLinks() {
  const songs = useApp((s) => s.songs);
  const active = useApp((s) => s.activeSong);
  const collection = useDeckSync((s) => s.collection);
  const [note, setNote] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const run = async (fn: () => Promise<string>) => {
    try { const line = await fn(); if (line) setNote(line); } catch (e) { setNote(`⚠ ${(e as Error).message}`); }
  };
  const activeSong = songs[active];
  return (
    <div className="ds-links">
      <div className="ds-links-head">
        <span className="ds-h">REKORDBOX</span>
        <button
          className="ds-btn"
          data-help-title="IMPORT REKORDBOX XML"
          data-help="Read the DJ’s rekordbox collection (rekordbox › File › Export Collection in xml format) and link every set-list song it holds — by the same audio file, the same file name and length, or the same title. Each linked song carries the track’s title, artist, length, cues and beat grid."
          onClick={() => (isNative() ? void run(importRekordboxXml) : fileInput.current?.click())}
        >IMPORT REKORDBOX XML</button>
        <input ref={fileInput} type="file" accept=".xml" style={{ display: 'none' }} onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void run(async () => importRekordboxXmlText(await f.text(), f.name));
          e.target.value = '';
        }} />
        <button
          className="ds-btn"
          disabled={!activeSong?.dj?.grid?.length}
          data-help-title="USE REKORDBOX GRID"
          data-help="Replace the active song’s BPM / BEAT GRID with rekordbox’s grid for it (from the imported XML): the bars, phases and beat-synced lanes then land on the same beats the DJ sees. Notes and keys keep their times; one undo."
          onClick={() => void run(applyRekordboxGrid)}
        >USE REKORDBOX GRID</button>
      </div>
      {(note || collection) && <div className="ds-note">{note || `${collection!.file} · ${collection!.tracks} tracks · ${collection!.linked} linked`}</div>}
      {songs.map((s, i) => (s.filler ? null : (
        <div key={s.id} className={`ds-link-row${i === active ? ' active' : ''}`}>
          <span className="ds-link-song">{s.name}</span>
          {s.dj
            ? <>
                <span className="ds-link-rb">{s.dj.artist ? `${s.dj.artist} — ` : ''}{s.dj.title}{s.dj.durationSec ? ` · ${fmtTime(s.dj.durationSec).slice(0, 5)}` : ''}{s.dj.cues?.length ? ` · ${s.dj.cues.length} cue${s.dj.cues.length === 1 ? '' : 's'}` : ''}{s.dj.grid?.length ? ' · grid' : ''}{s.dj.deckKeys?.length ? ` · seen on ${s.dj.deckKeys.length} deck${s.dj.deckKeys.length === 1 ? '' : 's'}` : ''}</span>
                <button className="ds-x" data-help-title="UNLINK" data-help={`Forget that “${s.name}” is the rekordbox track “${s.dj.title}”. DECK SYNC then matches it by its name again.`} onClick={() => unlinkSong(i)}>✕</button>
              </>
            : <span className="ds-link-none">not linked · matched by name</span>}
        </div>
      )))}
    </div>
  );
}

export function DeckSyncCaption() {
  const on = normalizeDeckSync(useSettings((s) => s.set.deckSync)).on;
  const snap = useDeckSync((s) => s.snap);
  const following = useDeckSync((s) => s.following);
  const mix = normalizeDeckSync(useSettings((s) => s.set.deckSync)).mix;
  if (!on && !mix) return <span className="pcap small">OFF</span>;
  return <span className="pcap small">{following ? `FOLLOWING ${deckLabel(following)}` : snap?.joined ? `PLAYER ${snap.ourDevice}` : on ? (snap?.state ?? '').toUpperCase() : 'MIX'}</span>;
}

export function DeckSyncPanel() {
  const cfg = normalizeDeckSync(useSettings((s) => s.set.deckSync));
  const snap = useDeckSync((s) => s.snap);
  const following = useDeckSync((s) => s.following);
  const [showNet, setShowNet] = useState(false);
  const decks = snap?.decks ?? [];
  const status = !isNative()
    ? 'DECK SYNC needs the desktop app — the browser cannot reach the Pro DJ Link network.'
    : !cfg.on ? (cfg.mix ? 'Pro DJ Link off — DECK SYNC follows what MIX hears.' : 'Off. Switch DECK SYNC on to join the Pro DJ Link network and follow the decks — or LISTEN TO THE MIX below for Serato, Traktor and turntables.')
    : snap?.error || snap?.message || 'starting…';
  return (
    <div className="ds-body">
      <div className="ds-bar">
        <div className={`mini-toggle${cfg.on ? ' on' : ''}`} data-help-title="DECK SYNC on / off" data-help="On: StruKture joins the Pro DJ Link network (CDJ-3000s, NXS2s, XDJs, a DJM, rekordbox in LINK mode), shows every deck and — with FOLLOW — plays the set-list song the chosen deck plays, at its playhead and pitch. The TIMECODE generator, ROUTING and every app that follows StruKture then follow the decks." onClick={() => setDeckSync({ on: !cfg.on }, 'DECK SYNC')}><div /></div>
        <div
          className={`tc-follow${cfg.follow ? ' on' : ''}`}
          data-help-title="FOLLOW"
          data-help="The transport plays the song the chosen deck plays: the song is activated when the deck loads it, the playhead stays on the deck’s (re-aligned past 40 ms), play and pause follow the deck, and a stopped deck that is cued moves the playhead with it. Pause StruKture by hand to hold; press play to follow again. A track that is not in the set list pauses StruKture — or, with FILLER lit, starts the DEFAULT filler (a player still sending the track’s details gets up to 1.5 s first). A filler you start by hand holds FOLLOW until the deck plays another track; PANIC stops a running filler, and FOLLOW then holds until the deck plays another track, or you start a song or a filler."
          onClick={() => setDeckSync({ follow: !cfg.follow }, 'DECK SYNC follow')}
        >FOLLOW</div>
        <select className="ds-mode" value={cfg.mode} data-help-title="Which deck drives the show" data-help="ON AIR: the deck playing on air — it stays on that deck through a blend and moves on when that deck stops or its fader closes (needs a DJM on the network; without one, the tempo master). MASTER: the tempo master deck (the DJ hands it to the deck that takes the mix). PLAYER: always the same player. A / B: the deck designator A or B holds (DECK VIEWER: AUTO takes the first deck that connects, or pin one). MIX: the song LISTEN TO THE MIX hears leading the mix. ON AIR and MASTER also follow MIX while no player on the network has a track." onChange={(e) => setDeckSync({ mode: e.target.value as typeof cfg.mode }, 'DECK SYNC follows')}>
          <option value="onair">ON AIR</option>
          <option value="master">MASTER</option>
          <option value="a">A</option>
          <option value="b">B</option>
          <option value="player">PLAYER</option>
          <option value="mix">MIX</option>
        </select>
        {cfg.mode === 'player' && (
          <select className="ds-mode" value={cfg.player} data-help-title="Player to follow" data-help="The player number DECK SYNC follows whatever the others do." onChange={(e) => setDeckSync({ player: Number(e.target.value) }, 'DECK SYNC player')}>
            {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        )}
        <div className={`tc-follow${cfg.pitch ? ' on' : ''}`} data-help-title="PITCH" data-help="Follow the DJ’s pitch with the playback rate, so the song runs at the deck’s speed — with ROUTING, the apps that follow StruKture and the LTC from this page (Windows). MTC, Art-Net timecode and StruKture’s own LTC on a Mac run at ×1.00 on the Generator and step every few seconds to catch up (the TIMECODE panel’s IN SYNC dot shows it). Off: the song plays at 100 % and DECK SYNC seeks it back onto the deck each time it drifts 40 ms — every output jumps then." onClick={() => setDeckSync({ pitch: !cfg.pitch }, 'DECK SYNC follows the pitch')}>PITCH</div>
        <label className="ds-trim" data-help-title="TRIM (ms)" data-help="Added to the deck’s playhead: + puts StruKture later in the song. Use it when a file decodes with a different start offset than the player (some MP3s), or to lead the lights.">
          TRIM
          <input type="number" step={5} value={cfg.trimMs} onChange={(e) => setDeckSync({ trimMs: Number(e.target.value) || 0 })} />
          ms
        </label>
        {/* FILLER FALLBACK [0.58.0] */}
        <div className={`tc-follow${cfg.fillerFallback ? ' on' : ''}`} data-help-title="FILLER"
          data-help={`FILLER FALLBACK. On: when the deck FOLLOW follows plays a track that is not in the set list, the DEFAULT filler starts instead of a pause — its routes and loops run on that deck's beat — and a set-list track coming on brings its song back. A player still sending the track's details gets up to 1.5 s first, so a set-list track whose title is on its way does not start the filler. A filler you start by hand holds FOLLOW until the deck plays another track. Off: FOLLOW pauses on such a track.${defaultFillerIndex() < 0 ? ' The set list has no filler yet: SET LIST › + FILLER makes one.' : ''}`}
          onClick={() => setFillerFallback(!cfg.fillerFallback, 'ui')}>FILLER</div>
        <div style={{ flex: 1 }} />
        <div className={`tc-follow${showNet ? ' on' : ''}`} data-help-title="NETWORK" data-help="Show the network settings: join or only listen, StruKture’s player number, the network adapter, track details." onClick={() => setShowNet(!showNet)}>NETWORK</div>
      </div>
      {showNet && <NetworkSettings />}
      <div className="ds-status">{status}{cfg.on && snap?.mixerPresent ? ` · mixer ${snap.mixerName || 'on the network'}` : ''}</div>
      {cfg.on && decks.filter((d) => !d.mix).length === 0 && isNative() && <div className="tc-note">No decks yet. Connect this computer to the players’ network switch (or the mixer’s LINK port) — players appear within two seconds of being heard.</div>}
      {decks.map((d) => <DeckRow key={d.player} d={d} following={following === d.player} />)}
      <MixSection />
      <AbletonLinkSection />
      <SongLinks />
      {cfg.on && snap && <div className="tc-note">{snap.statusPackets} status · {snap.beatPackets} beats · {snap.positionPackets} positions{snap.lastPacketAgeMs != null ? ` · last ${Math.round(snap.lastPacketAgeMs)} ms ago` : ''}</div>}
    </div>
  );
}
